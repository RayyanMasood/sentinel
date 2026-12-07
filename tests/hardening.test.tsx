// Adversarial regression tests for Phase 1 hardening fixes.
import { expect, mock } from 'claude-code/testing'
import type { Run } from '../types'
import { BUILTIN_FLOWS } from '../hooks/builtins'
import {
  K, STATE_SETTINGS, WORKFLOWS, act, emptyRun, globsMeet, heard, isTrivialCheck, observe, startCheck, stopSettled, waitingOn, blockedOn, fixOf,
  type PlanInput,
} from '../hooks/core'
import { HOME, REFUND, ROOT, TOOL, engine, openPage, said, test, until } from './kit'

const PLAN: PlanInput = {
  action: 'define',
  title: 'Hardening test plan',
  states: [
    { id: 'explore', label: 'Read codebase' },
    { id: 'service', label: 'Refund service', check: 'npm test -- refund', files: ['src/refund*.ts', 'tests/refund*.test.ts'] },
    { id: 'verify', label: 'Full suite', check: 'npm test' },
  ],
  loops: [['verify', 'service']],
}

async function toService($: any, eng: ReturnType<typeof engine>) {
  await $.tool.call({ tool: 'ExitPlanMode' })
  await $.tool.call({ tool: TOOL, ...PLAN })
  await $.tool.call({ tool: 'Read', file_path: REFUND })
  await $.tool.call({ tool: TOOL, action: 'advance', to: 'service', evidence: 'read it' })
  return eng
}

const plan = ($: any, input: object) => $.tool.call({ tool: TOOL, ...input })
const savedRun = async ($: any, eng: ReturnType<typeof engine>) => {
  await plan($, { action: 'status' })
  await plan($, { action: 'status' })
  return JSON.parse(eng.files[`${ROOT}/.sentinel/run.json`]!) as Run
}

test('1. amend blocks wildcard globs over breaking paths and catches nested breaking files at edit time', async ($: any, on: any) => {
  const eng = await toService($, engine(on))
  for (const files of [['**'], ['*'], ['**/*.ts'], ['.sentinel/run.json'], ['.env.*']]) {
    const res = said(await plan($, { action: 'amend', files, reason: 'wide access' }))
    expect(res).toMatch(/breaking|cannot be added/i)
  }
  // Narrow subtree src/** is allowed as non-breaking amend, but auth/migrations inside it stay guarded at edit time.
  expect(said(await plan($, { action: 'amend', files: ['src/**'], reason: 'other src helpers' }))).toMatch(/Amended service/)
  expect(said(await $.tool.call({ tool: 'Edit', file_path: `${ROOT}/src/utils/fmt.ts`, old_string: 'a', new_string: 'b' }))).toBe('ok')
  const blockedAuth = said(await $.tool.call({ tool: 'Edit', file_path: `${ROOT}/src/auth/login.ts`, old_string: 'a', new_string: 'b' }))
  expect(blockedAuth).toMatch(/breaking list/)

  // Breaking escalation + user reply + explicit breaking amend unlocks src/auth/login.ts, while src/migrations/001.sql stays blocked.
  await plan($, { action: 'escalate', kind: 'breaking', reason: 'touch auth login' })
  await $.prompt.submit({ text: 'Yes, update src/auth/login.ts.', origin: { kind: 'composer' } })
  expect(said(await plan($, { action: 'amend', files: ['src/auth/login.ts'], reason: 'user approved auth login change' }))).toMatch(/Amended service/)
  expect(said(await $.tool.call({ tool: 'Edit', file_path: `${ROOT}/src/auth/login.ts`, old_string: 'a', new_string: 'b' }))).toBe('ok')
  expect(said(await $.tool.call({ tool: 'Edit', file_path: `${ROOT}/src/migrations/001.sql`, old_string: 'a', new_string: 'b' }))).toMatch(/breaking list/)
  void eng
})

test('2. escalate(breaking) waits for actual user reply via prompt or AskUserQuestion, except hands-free', async ($: any, on: any) => {
  const eng = await toService($, engine(on))
  // Immediate amend after escalate(breaking) in same turn is refused.
  await plan($, { action: 'escalate', kind: 'breaking', reason: 'need lodash' })
  expect(said(await plan($, { action: 'amend', files: ['package.json'], reason: 'add lodash' }))).toMatch(/Waiting for the user's answer/)

  // Answered via AskUserQuestion dialog unlocks once, then re-locks.
  eng.setDialog(async () => ({ result: { answers: { 'Approve package.json?': 'Yes' } }, text: 'answered' }))
  expect(said(await $.tool.call({ tool: 'AskUserQuestion', questions: [{ question: 'Approve package.json?', options: [] }] }))).toBe('answered')
  expect(said(await plan($, { action: 'amend', files: ['package.json'], reason: 'approved via dialog' }))).toMatch(/Amended service/)
  expect(said(await plan($, { action: 'amend', files: ['.env'], reason: 'sneak env' }))).toMatch(/escalate/)

  // Hands-free still unlocks immediately.
  await $.command.run({ command: 'sentinel', args: 'hands-free' })
  expect(said(await plan($, { action: 'escalate', kind: 'breaking', reason: 'need env' }))).toMatch(/hands-free/i)
  expect(said(await plan($, { action: 'amend', files: ['.env'], reason: 'hands-free env' }))).toMatch(/Amended service/)
})

test('3. decide() does not clear unanswered breaking or stuck escalations, while blocked still clears', () => {
  const T0 = Date.UTC(2026, 9, 26, 9, 0, 0)
  const base = act({ ...emptyRun(), signedOff: true }, PLAN, '09:00', {}, T0).run
  const rSvc = act(base, { action: 'advance', to: 'service', evidence: 'ok' }, '09:01', {}, T0 + 1000).run

  // Unanswered breaking escalation stays waiting across decide().
  const brk = act(rSvc, { action: 'escalate', kind: 'breaking', reason: 'need dep' }, '09:02', {}, T0 + 2000).run
  expect(waitingOn(brk)).toBe(true)
  expect(brk.breakingAt).toBe(T0 + 2000)
  expect(brk.breakingOk).toBe(false)
  const afterDecide = act(brk, { action: 'decide', topic: 'other', choice: 'x', reason: 'y' }, '09:03', {}, T0 + 3000).run
  expect(waitingOn(afterDecide)).toBe(true)
  expect(afterDecide.breakingAt).toBe(T0 + 2000)
  expect(afterDecide.breakingOk).toBe(false)

  // Unanswered stuck escalation stays waiting across decide().
  let stuckRun = rSvc
  for (let i = 0; i < 3; i++) stuckRun = observe(stuckRun, { kind: 'plan', label: 'plan advance → verify', denied: true }, '09:03').run
  const stuckEsc = act(stuckRun, { action: 'escalate', kind: 'stuck', reason: 'stuck' }, '09:04', {}, T0 + 4000).run
  expect(waitingOn(stuckEsc)).toBe(true)
  const stuckAfterDecide = act(stuckEsc, { action: 'decide', topic: 'note', choice: 'try x', reason: 'r' }, '09:05', {}, T0 + 5000).run
  expect(waitingOn(stuckAfterDecide)).toBe(true)

  // Blocked escalation still clears when Claude decides an alternative (preserving existing behavior).
  const blk = act(rSvc, { action: 'escalate', kind: 'blocked', reason: 'Mac locked' }, '09:06', {}, T0 + 6000).run
  expect(blockedOn(blk)?.what).toBe('Mac locked')
  const blkDecided = act(blk, { action: 'decide', topic: 'machine', choice: 'use linux', reason: 'works' }, '09:07', {}, T0 + 7000).run
  expect(blockedOn(blkDecided)).toBeUndefined()
})

test('4. amend({ check }) blocks no-op checks, requires breaking approval to replace, and re-arms fails-first', async ($: any, on: any) => {
  const eng = engine(on)
  await $.tool.call({ tool: 'ExitPlanMode' })
  await plan($, PLAN)
  // On explore (no check yet), trivial checks are refused, real check is accepted without escalation.
  for (const check of ['true', ':', 'exit 0', 'echo ok', 'npm test || true', 'npm test || :']) {
    expect(said(await plan($, { action: 'amend', check, reason: 'skip' }))).toMatch(/no-op check/)
  }
  expect(said(await plan($, { action: 'amend', check: 'npm test -- explore', reason: 'verify read' }))).toMatch(/Amended explore/)

  // Advance into service (runs fails-first startCheck).
  eng.setBash({ fail: false, text: 'ok' })
  await plan($, { action: 'advance', to: 'service', evidence: 'ok' })
  const r1 = await savedRun($, eng)
  expect(r1.startChecked).toContain('service')
  expect(startCheck(r1)).toBeUndefined()

  // Replacing existing check on service requires breaking escalation + user reply, then re-arms fails-first.
  expect(said(await plan($, { action: 'amend', check: 'npm test -- other', reason: 'narrower' }))).toMatch(/needs the user's OK/)
  const cmdsBefore = eng.commands.length
  await plan($, { action: 'escalate', kind: 'breaking', reason: 'change check command' })
  await $.prompt.submit({ text: 'Yes, run npm test -- other instead.', origin: { kind: 'composer' } })
  const amended = await plan($, { action: 'amend', check: 'npm test -- other', reason: 'narrower' })
  expect(said(amended)).toMatch(/Amended service/)
  expect(eng.commands.slice(cmdsBefore).some((c: string) => c.includes('npm test -- other'))).toBe(true)
  expect(String(amended.context ?? '')).toMatch(/already passes at the start of service/)

  // Pure core check: amending check clears startChecked so startCheck() returns the new check.
  const t0 = Date.UTC(2026, 9, 26, 9, 0, 0)
  let rCore = act({ ...emptyRun(), signedOff: true }, PLAN, '09:00', {}, t0).run
  rCore = act(rCore, { action: 'advance', to: 'service', evidence: 'ok' }, '09:01', {}, t0 + 1000).run
  rCore = { ...rCore, startChecked: ['service'] }
  expect(startCheck(rCore)).toBeUndefined()
  rCore = heard(act(rCore, { action: 'escalate', kind: 'breaking', reason: 'swap check' }, '09:02', {}, t0 + 2000).run, t0 + 3000)
  const coreAmend = act(rCore, { action: 'amend', check: 'npm test -- other', reason: 'new check' }, '09:03', {}, t0 + 4000).run
  expect(startCheck(coreAmend)).toBe('npm test -- other')
})

test('5. fails-without-change waiver requires user approval or hands-free mode', async ($: any, on: any) => {
  const eng = engine(on)
  eng.files[`${ROOT}/.sentinel/library.json`] = JSON.stringify({ on: { 'fails-without-change': true, 'quote-the-source': false } })
  eng.setBash(cmd => (cmd.includes('/sentinel-wo-') ? { fail: false, text: 'pass' } : { fail: false, text: 'pass' }))
  await $.tool.call({ tool: 'ExitPlanMode' })
  await plan($, PLAN)
  await $.tool.call({ tool: 'Read', file_path: REFUND })
  await plan($, { action: 'advance', to: 'service', evidence: 'ok' })
  await $.tool.call({ tool: 'Write', file_path: REFUND, content: 'v2' })
  await $.tool.call({ tool: 'Write', file_path: `${ROOT}/tests/refund.test.ts`, content: 't2' })

  const refused = said(await plan($, { action: 'advance', to: 'verify' }))
  expect(refused).toMatch(/escalate/)
  expect(said(await plan($, { action: 'decide', topic: 'fails-without-change', choice: 'waive', reason: 'refactor' }))).toMatch(/needs the user's OK/)

  await plan($, { action: 'escalate', kind: 'breaking', reason: 'refactor keeps passing' })
  await $.prompt.submit({ text: 'Okay, waive fails-without-change for this refactor.', origin: { kind: 'composer' } })
  expect(said(await plan($, { action: 'decide', topic: 'fails-without-change', choice: 'waive', reason: 'user approved' }))).toMatch(/Recorded/)
  expect(said(await plan($, { action: 'advance', to: 'verify' }))).toMatch(/Moved to verify/)
  void eng
})

test('6 & 7. .sentinel/* and ~/.sentinel/* are protected from edits and Bash mutations', async ($: any, on: any) => {
  await toService($, engine(on))
  for (const path of [
    `${ROOT}/.sentinel/run.json`,
    `${ROOT}/.sentinel/draft.json`,
    `${ROOT}/.sentinel/system.json`,
    `${ROOT}/.sentinel/marks.json`,
    `${ROOT}/.sentinel/checks.json`,
    `${ROOT}/.sentinel/flows/x.json`,
    `${ROOT}/.sentinel/instructions/x.json`,
    `${HOME}/.sentinel/flows/x.json`,
    `${HOME}/.sentinel/instructions/x.json`,
  ]) {
    expect(said(await $.tool.call({ tool: 'Write', file_path: path, content: '{}' }))).toMatch(/managed by Sentinel|Library/)
    expect(said(await $.tool.call({ tool: 'NotebookEdit', notebook_path: path, new_source: '{}' }))).toMatch(/managed by Sentinel|Library/)
  }
  for (const cmd of [
    'echo {} > .sentinel/run.json',
    'rm .sentinel/run.json',
    "sed -i 's/a/b/' .sentinel/library.json",
    `node -e "require('fs').writeFileSync('.sentinel/run.json','{}')"`,
  ]) {
    expect(said(await $.tool.call({ tool: 'Bash', command: cmd }))).toMatch(/cannot be modified from the shell/)
  }
  expect(said(await $.tool.call({ tool: 'Bash', command: 'cat .sentinel/system.json' }))).toBe('ok')
  expect(said(await $.tool.call({ tool: 'Bash', command: 'ls .sentinel' }))).toBe('ok')
})

test('8. outside-root edits are blocked for main, member, workflow, and wait:before, with main plan/memory allowlist', async ($: any, on: any) => {
  const clock = mock.clock(on)
  const eng = engine(on)
  on('tool.call', { tool: 'Workflow' }, () => ({ result: { runId: 'wf_1', taskId: 't1' }, text: 'Workflow started' }))
  await openPage($, clock)
  await $.command.run({ command: 'sentinel', args: 'parallel on' })
  eng.files[`${ROOT}/.sentinel/library.json`] = JSON.stringify({ on: { [WORKFLOWS]: true, 'quote-the-source': false } })

  await $.command.run({ command: 'sentinel', args: 'lock' })
  const drafted = await plan($, {
    action: 'define', title: 'Scope test',
    states: [
      { id: 'prep', label: 'Prep', wait: 'before', files: ['src/prep.ts'] },
      { id: 'scan', label: 'Scan', files: [], needs: ['prep'], workflow: { agents: 2, model: 'sonnet', why: 'split reads' } },
      { id: 'ui', label: 'UI', check: 'npm test -- ui', files: ['ui/**'], needs: [] },
    ],
  })
  expect(said(drafted)).toMatch(/Draft saved/)
  await until(clock, () => eng.snap().draftKey)
  eng.page({ kind: 'wfrow', draft: eng.snap().draftKey, state: 'scan', keep: true })
  await until(clock, () => JSON.parse(eng.files[`${ROOT}/.sentinel/draft.json`] ?? '{}')?.draft?.plan?.states?.find((s: any) => s.id === 'scan')?.workflow?.ok)
  await $.command.run({ command: 'sentinel', args: 'lock' })

  // wait: 'before' blocks even allowlisted ~/.claude/plans edits before proposal approval.
  expect(said(await $.tool.call({ tool: 'Write', file_path: `${HOME}/.claude/plans/p.md`, content: 'x' }))).toMatch(/asks the user before you start/)

  // Start member for ui (needs: []) and check member outside-root write is denied.
  expect(said(await plan($, { action: 'brief', to: 'ui', brief: 'build ui' }))).toMatch(/Started a member agent for ui/)
  const memberId = eng.agents().at(-1)!.id
  expect(said(await $.tool.call({ tool: 'Write', file_path: 'C:/elsewhere/x.ts', content: 'x', agentId: memberId }))).toMatch(/not outside the project/)
  expect(said(await $.tool.call({ tool: 'Write', file_path: `${HOME}/.claude/plans/p.md`, content: 'x', agentId: memberId }))).toMatch(/not outside the project/)

  // Approve prep proposal via dialog, verify main allowlist works and arbitrary outside paths remain blocked.
  eng.setDialog(async (e: any) => ({ result: { answers: { [e.questions[0].question]: 'Yes, go ahead' } }, text: 'Yes, go ahead' }))
  await plan($, { action: 'propose', intent: 'edit prep' })
  eng.setDialog(undefined)
  expect(said(await $.tool.call({ tool: 'Write', file_path: `${HOME}/.claude/plans/p.md`, content: 'x' }))).toBe('ok')
  expect(said(await $.tool.call({ tool: 'Write', file_path: `${HOME}/.claude/projects/sentinel/memory/MEMORY.md`, content: 'm' }))).toBe('ok')
  expect(said(await $.tool.call({ tool: 'Write', file_path: 'C:/elsewhere/notes.md', content: 'x' }))).toMatch(/outside the project/)

  // Move to workflow step scan and verify workflow agent cannot edit outside root (even allowlisted).
  await plan($, { action: 'advance', to: 'scan', evidence: 'prep done' })
  await $.tool.call({ tool: 'Workflow', tool_use_id: 'call-1', script: 'export default {}' })
  const wfSpawn = await $.agent.spawn({ tool_use_id: 'call-1', prompt: 'scan', description: 'wf1', subagentType: 'general-purpose', provider: { plugin: 'engine', tier: 'core' }, parentModel: 'opus', background: true, fork: false, model: 'sonnet', workflow: { runId: 'wf_1', agentIndex: 1 } })
  expect(said(await $.tool.call({ tool: 'Write', file_path: `${HOME}/.claude/plans/p.md`, content: 'x', agentId: wfSpawn.agentId }))).toMatch(/cannot edit files outside the project/)
})

test('9 & 10. fixOf rejects read-only and workflow states, and close-phase fix uses wait:before without **', () => {
  const base: Run = {
    ...emptyRun(),
    plan: {
      title: 'P', loops: [], lockedAt: '09:00',
      states: [
        { id: 'api', label: 'API', check: 'npm test', files: ['api/**'] },
        { id: 'read', label: 'Read', files: [] },
        { id: 'scan', label: 'Scan', files: [], workflow: { agents: 2, model: 'sonnet', why: 'read' } },
      ],
    },
    done: ['api'],
    active: 'read',
  }
  expect(fixOf(base, 'api/a.ts')).toBeUndefined()
  expect(fixOf({ ...base, active: 'scan' }, 'api/a.ts')).toBeUndefined()

  const closePhase = BUILTIN_FLOWS.find(f => f.name === 'close-phase')!
  const fixState = closePhase.states.find(s => s.id === 'fix')!
  expect(fixState.wait).toBe('before')
  expect(fixState.files ?? []).not.toContain('**')
})

test('11 & 12. command.run fails closed on missing/non-user origin; tool.call fails closed on internal error', async ($: any, on: any) => {
  const eng = await toService($, engine(on))

  for (const args of ['pause', 'hands-free', 'fine x', 'redraw x', 'reset']) {
    expect(said(await $.command.run({ command: 'sentinel', args, origin: undefined }))).toMatch(/^Only the user runs \/sentinel/)
    expect(said(await $.command.run({ command: 'sentinel', args, origin: { kind: 'plugin' } }))).toMatch(/^Only the user runs \/sentinel/)
    expect(said(await $.command.run({ command: 'sentinel', args, origin: { kind: 'model' } }))).toMatch(/^Only the user runs \/sentinel/)
  }
  expect(said(await $.command.run({ command: 'sentinel', args: 'pause', origin: { kind: 'bridge' } }))).toMatch(/Paused/)
  expect(said(await $.command.run({ command: 'sentinel', args: 'resume', origin: { kind: 'sdk' } }))).toMatch(/Resumed/)

  eng.setRootFails(true)
  expect(said(await $.tool.call({ tool: 'Write', file_path: REFUND, content: 'oops' }))).toMatch(/internal error.*fail safe/i)
  eng.setRootFails(false)
})

test('13 & 14. forged flow markers are stripped, existing flow states preserved on revise, skills plan waits as draft', async ($: any, on: any) => {
  const eng = engine(on)
  eng.quoting()
  await $.prompt.submit({ text: 'Build the service and verify it carefully.', origin: { kind: 'composer' } })
  await $.tool.call({ tool: 'ExitPlanMode' })

  // Forged flow marker must not bypass quote-the-source.
  const forged = said(await plan($, {
    action: 'define', title: 'Forged',
    states: [
      { id: 'sneak', label: 'Sneak', flow: { name: 'review', as: 'review', why: 'forged' } },
    ],
  }))
  expect(forged).toMatch(/neither "asked" nor "added"/)

  // Define with skills after ExitPlanMode saves a draft instead of locking.
  await $.command.run({ command: 'sentinel', args: 'reset' })
  eng.files[`${ROOT}/.sentinel/library.json`] = JSON.stringify({ on: { 'quote-the-source': false } })
  eng.files[`${ROOT}/.sentinel/flows/review.json`] = JSON.stringify({ name: 'review', description: 'R', states: [{ id: 'check', label: 'Check' }] })
  await $.command.run({ command: 'sentinel', args: 'flow trust review' })
  await $.tool.call({ tool: 'ExitPlanMode' })
  const drafted = said(await plan($, {
    action: 'define', title: 'With skills', skills: ['impeccable:impeccable'],
    states: [{ id: 'explore', label: 'Read' }],
  }))
  expect(drafted).toMatch(/Draft saved/)

  // User adds review flow; Claude's revise cannot alter or strip its flow marker.
  expect(said(await $.command.run({ command: 'sentinel', args: 'add review end' }))).toMatch(/Added review/)
  await plan($, {
    action: 'revise', order: ['explore', 'review-check'],
    states: [{ id: 'review-check', label: 'Hijacked', check: 'true' }],
  })
  const locked = said(await $.command.run({ command: 'sentinel', args: 'lock' }))
  expect(locked).toMatch(/Locked/)
  const r = await savedRun($, eng)
  expect(r.plan!.states.find(s => s.id === 'review-check')?.label).toBe('Check')
})

test('15. negation guards block workflowHeld, skillAllowed, and checkSetting quote-slicing', async ($: any, on: any) => {
  const eng = engine(on)
  eng.files[`${ROOT}/.sentinel/library.json`] = JSON.stringify({ on: { [WORKFLOWS]: true, [STATE_SETTINGS]: true, 'quote-the-source': false } })
  on('tool.call', { tool: 'Skill' }, () => ({ result: {}, text: 'loaded' }))
  on('tool.call', { tool: 'Workflow' }, () => ({ result: { runId: 'wf1' }, text: 'wf' }))

  await $.command.run({ command: 'sentinel', args: 'lock' })
  // Sliced quote inside a negated clause is refused.
  await $.prompt.submit({ text: "please don't turn off failure-list for this state, keep standard otherwise", origin: { kind: 'composer' } })
  const negSetting = said(await plan($, {
    action: 'define', title: 'Neg',
    settings: [{ name: 'failure-list', on: false, quote: 'turn off failure-list for this state' }],
    states: [{ id: 'work', label: 'Work', files: ['src/**'] }],
  }))
  expect(negSetting).toMatch(/not to do that/)

  await plan($, { action: 'define', title: 'Neg', states: [{ id: 'work', label: 'Work', files: ['src/**'] }] })
  await $.command.run({ command: 'sentinel', args: 'lock' })

  await $.prompt.submit({ text: "don't use a workflow and avoid impeccable here, no workflow please", origin: { kind: 'composer' } })
  expect(said(await $.tool.call({ tool: 'Workflow', script: 'x' }))).toMatch(/Sentinel holds the Workflow call/)
  expect(said(await $.tool.call({ tool: 'Skill', skill: 'impeccable:impeccable' }))).toMatch(/Sentinel holds the skill/)

  // A positive clause after a negated clause unlocks only the positively named item.
  await $.prompt.submit({ text: "don't touch tests, use impeccable for the screen", origin: { kind: 'composer' } })
  expect(said(await $.tool.call({ tool: 'Skill', skill: 'impeccable:impeccable' }))).toBe('loaded')
})

test('16. overseer FINE cooldown expires after 2*K steps', () => {
  const T0 = Date.UTC(2026, 9, 26, 9, 0, 0)
  const planRun = act({ ...emptyRun(), signedOff: true }, PLAN, '09:00', {}, T0).run
  let r = act(planRun, { action: 'advance', to: 'service', evidence: 'ok' }, '09:01', {}, T0 + 1000).run
  r = observe(r, { kind: 'check', label: 'npm test -- refund', pass: false, sig: 'f1', sigText: 'fail', fails: 1 }, '09:02').run
  while (!r.traps.length) r = observe(r, { kind: 'look', label: 'Read', fp: 'same' }, '09:02').run
  const step0 = r.step
  // Simulate overseer FINE lifting with cooldown 2*K.
  r = { ...r, traps: r.traps.map((t, idx) => (idx === 0 ? { ...t, end: step0, muted: true as const, mutedUntil: step0 + 2 * K } : t)) }
  for (let i = 0; i < 2 * K; i++) r = observe(r, { kind: 'look', label: 'Read', fp: 'same' }, '09:03').run
  expect(r.traps).toHaveLength(1)
  r = observe(r, { kind: 'look', label: 'Read', fp: 'same' }, '09:04').run
  expect(r.traps).toHaveLength(2)
})

test('17. globsMeet detects segment-aware glob intersections without false positives', () => {
  expect(globsMeet('src/*.ts', 'src/a*')).toBe(true)
  expect(globsMeet('src/**/*.ts', 'src/api/**')).toBe(true)
  expect(globsMeet('a*.ts', '*b.ts')).toBe(true)
  expect(globsMeet('src/pay', 'src/pay/a.ts')).toBe(true)
  expect(globsMeet('src/*.ts', 'src/*.js')).toBe(false)
  expect(globsMeet('src/a/*.ts', 'src/b/*.ts')).toBe(false)
  expect(globsMeet('src/pay', 'src/payments/a.ts')).toBe(false)
  expect(globsMeet('foo*', 'bar*')).toBe(false)
  // A ** inside a segment matches within one segment too.
  expect(globsMeet('a**b', 'ab*')).toBe(true)
  expect(globsMeet('src/a**b.ts', 'src/ab.ts')).toBe(true)
  expect(globsMeet('a**b', 'ac*')).toBe(true)
  expect(globsMeet('a**b', 'ba*')).toBe(false)
})

test('18. shell checks are brace-grouped against ||, ;, and # comments', async ($: any, on: any) => {
  const eng = engine(on)
  await $.tool.call({ tool: 'ExitPlanMode' })
  await plan($, {
    action: 'define', title: 'Group',
    states: [
      { id: 'work', label: 'Work', check: 'false || true; echo ok # comment', files: ['src/**'] },
    ],
  })
  await $.tool.call({ tool: 'Edit', file_path: REFUND, old_string: 'a', new_string: 'b' })
  await plan($, { action: 'advance', to: 'done', outcome: 'done' })
  expect(eng.commands.at(-1)).toBe(`(cd '${ROOT}' && {\nfalse || true; echo ok # comment\n}); echo "[sentinel] exit $?"`)
})

test('19. edit refusals for wait:before and outside-project record actual reasons in audit', async ($: any, on: any) => {
  const eng = engine(on)
  await $.tool.call({ tool: 'ExitPlanMode' })
  await plan($, {
    action: 'define', title: 'RefusalReasons',
    states: [
      { id: 'design', label: 'Design', wait: 'before', files: ['src/**'], check: 'true' },
    ],
  })
  // Inside-root edit before proposal waits for OK.
  await $.tool.call({ tool: 'Write', file_path: `${ROOT}/src/new.ts`, content: 'x' })
  // Hands-free clears wait:before gating, then test outside-project refusal.
  await $.command.run({ command: 'sentinel', args: 'hands-free' })
  await $.tool.call({ tool: 'Write', file_path: 'C:/elsewhere/outside.ts', content: 'x' })
  const r = await savedRun($, eng)
  const audits = r.audit.filter(a => a.kind === 'refused').map(a => a.text)
  expect(audits.some(t => t.includes('waits for your OK') && !t.includes('out of scope'))).toBe(true)
  expect(audits.some(t => t.includes('outside the project') && !t.includes('out of scope'))).toBe(true)
})

test('20. refused loosening pickPreset writes zero times to .sentinel/library.json', async ($: any, on: any) => {
  const eng = engine(on)
  eng.files[`${HOME}/.sentinel/presets/quick/library.json`] = JSON.stringify({ weight: 'light' })
  eng.setWriteFails(/\.sentinel\/library\.json$/)
  await $.command.run({ command: 'sentinel', args: 'lock' })
  const denied = said(await plan($, {
    action: 'define', title: 'Loosen', preset: 'quick', reason: 'faster',
    states: [{ id: 'a', label: 'A', files: ['src/**'] }],
  }))
  expect(denied).toMatch(/loosens the rules/)
  expect(eng.files[`${ROOT}/.sentinel/library.json`]).toBeUndefined()
})

test('21. isTrivialCheck catches a no-op at the end and a pipe into a sink, and keeps real checks', () => {
  for (const c of ['npm test; true', 'npm test; echo done', 'npm test\necho done', 'npm test; cd ..', 'npm test | tee out.log',
    'npm test 2>&1 | tail -20', 'npm test | head', 'npm test |& tee log', 'npm test | cat', 'npm test && npm run lint | tee lint.log']) {
    expect([c, isTrivialCheck(c)]).toEqual([c, true])
  }
  for (const c of ['npm test', 'npm test && echo done', 'cd web; npm test', 'npm test; exit', 'npm test | grep -q passed',
    'set -o pipefail; npm test | tee out.log', 'set -eo pipefail\nnpm test 2>&1 | tail -20', 'true && npm test',
    'set -e; npm test; echo done', 'set -e\nnpm test\necho done', 'set -o errexit; npm test; true', 'set -euo pipefail; npm test | tee log; echo done']) {
    expect([c, isTrivialCheck(c)]).toEqual([c, false])
  }
})

test('22. a refusal, a ready press, a hint or a No at the stop does not approve a breaking escalation', async ($: any, on: any) => {
  const clock = mock.clock(on)
  const eng = await toService($, engine(on))
  await openPage($, clock)
  const refused = /Waiting for the user's answer|on the breaking list/
  await plan($, { action: 'escalate', kind: 'breaking', reason: 'need lodash' })
  // A typed refusal answers the escalation without approving it, and a later message can't approve it either.
  await $.prompt.submit({ text: 'No, leave package.json alone.', origin: { kind: 'composer' } })
  expect(said(await plan($, { action: 'amend', files: ['package.json'], reason: 'add lodash' }))).toMatch(refused)
  await $.prompt.submit({ text: 'Thanks, carry on with the tests.', origin: { kind: 'composer' } })
  expect(said(await plan($, { action: 'amend', files: ['package.json'], reason: 'add lodash' }))).toMatch(/on the breaking list/)
  // No in the dialog is a refusal too.
  await plan($, { action: 'escalate', kind: 'breaking', reason: 'need lodash' })
  eng.setDialog(async () => ({ result: { answers: { 'Add lodash to package.json?': "Don't add it" } }, text: 'answered' }))
  await $.tool.call({ tool: 'AskUserQuestion', questions: [{ question: 'Add lodash to package.json?', options: [] }] })
  expect(said(await plan($, { action: 'amend', files: ['package.json'], reason: 'add lodash' }))).toMatch(refused)
  // A ready press from the dashboard answers a blocked report, not the breaking question.
  await plan($, { action: 'escalate', kind: 'breaking', reason: 'need lodash' })
  await plan($, { action: 'escalate', kind: 'blocked', reason: 'Mac locked' })
  await until(clock, () => eng.snap().blocked?.what === 'Mac locked')
  eng.page({ kind: 'ready', state: 'service', at: eng.snap().blocked.at })
  await until(clock, () => eng.snap().blocked === undefined)
  expect(said(await plan($, { action: 'amend', files: ['package.json'], reason: 'add lodash' }))).toMatch(/Waiting for the user's answer/)
  // A plain yes approves it.
  await $.prompt.submit({ text: 'Yes, add lodash to package.json.', origin: { kind: 'composer' } })
  expect(said(await plan($, { action: 'amend', files: ['package.json'], reason: 'add lodash' }))).toMatch(/Amended service/)

  // In the core: a hint (heard without agreement) and a No at the stop leave it waiting; Yes at the stop approves.
  const T0 = Date.UTC(2026, 9, 26, 9, 0, 0)
  let r = act({ ...emptyRun(), signedOff: true }, PLAN, '09:00', {}, T0).run
  r = act(r, { action: 'advance', to: 'service', evidence: 'ok' }, '09:01', {}, T0 + 1000).run
  r = act(r, { action: 'escalate', kind: 'breaking', reason: 'need lodash' }, '09:02', {}, T0 + 2000).run
  expect(heard(r, T0 + 3000, false).breakingOk).toBe(false)
  const withStop = { ...r, pending: { state: 'service', at: T0 + 2500, step: r.step, kind: 'before' as const, text: 'x' } }
  expect(stopSettled(withStop, { how: 'no' }, '09:03', T0 + 3000).breakingOk).toBe(false)
  expect(stopSettled(withStop, { how: 'yes' }, '09:03', T0 + 3000).breakingOk).toBe(true)
})

test('23. with no plan running, a hook error holds only what reaches .sentinel/, and the shell guard covers PowerShell', async ($: any, on: any) => {
  const eng = engine(on)
  eng.setRootFails(true)
  expect(said(await $.tool.call({ tool: 'Write', file_path: REFUND, content: 'fine' }))).not.toMatch(/internal error/i)
  expect(said(await $.tool.call({ tool: 'Write', file_path: `${ROOT}/.sentinel/run.json`, content: '{}' }))).toMatch(/internal error.*fail safe/i)
  eng.setRootFails(false)
  for (const command of ['Remove-Item .sentinel\run.json', 'Set-Content -Path .sentinel/library.json -Value "{}"']) {
    expect(said(await $.tool.call({ tool: 'PowerShell', command }))).toMatch(/cannot be modified from the shell/)
  }
})
