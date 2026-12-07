import { atom, read, update } from 'claude-code'
import type { Args, EngineInterface, Next, Register, ToolCallResult } from 'claude-code'
import type { PlanSetting, PresetPick, Change, Checking, Depth, Drift, DriftFacts, FlowDef, Fingerprint, InstructionAt, InstructionDef, LibraryItem, LibraryScope, LibraryView, PresetView, MapLook, Marks, PlanLibrary, Run, Source, StateDef, Switches, SystemMap, Trap, View, Weight, Watch } from '../types'
import { areaOf, changesOf, driftOf, dropParts, envLeads, fingerprintMany, formatSystem, mergeDrawing, outlineOf, parseMarks, parsePlans, parseSystem, partsInside, unmappedFolders, verifyEvidence, withBase, withDrawn, withoutFine, withPlan, withProof, type Git } from './system'
import { BUILTINS, BUILTIN_FLOWS, WEIGHTS } from './builtins'
import { WEEKLY, keptPrices, parsePrices, perPoint, watch } from './usage'
import {
  K, AUTO_CAP, RETRIES, VIEWS, COMMANDS, helpText, blockedOn, act, addSpend, addUsage, autoContinue, besideNote, briefRefusal, emptyRun, failSig, fnv, forwardCheck, forwardState, freshCount, healthWord, heard, isLive, isUnfinished, laneCall, handsFree, capOf, HANDS_FREE, laneDone, lockDraft, memberByAgent, memberByFile, memberFail, memberIn,
  memberOff, knownPass, observe, revised, openTrap, recordStart, sameText, sweepChecks, untestedNote, lineNote, PARALLEL_DRAFT, touched, visitOf, startCheck, clocked, startMember, stopClock, outOfScope, priorChecks, relInput, relPath, sameCommand, stateOf, summarize,
  answered as settled, lastLines, withTail, fixChecks, fixOf, notYet, sweptPass, pendingOf, tailOf, waitOf, waitingOn, addFlow, dropFlow, flowOf, ruleText, withRules, type Acted, type Observed, type PlanInput, type Proofs, type Where,
  instructionOf, libraryOn, withWeight, librarySection, toldHere, mapHere, dropStates, addsMidRun, keepAdded, sourceText,
  rerunOf, snapWanted, snapTaken, helpedBy, type Without, keptSources, pathKey, askedLine, globMatch, globFolder, repoOf,
  stopAsk, readAnswer, stopSettled, stopText, signedDrops, dropAsk, dropText, redrawAsk, redrawSame, redrawText, type Answer, type StopAsk,
  timeDue, timeMarked, timeNote, overseerPrompt, overseerSays, type TimeMark, lookPrint, span, STATE_SETTINGS, WORKFLOWS, WORKFLOWS_OFF, withoutWorkflows, keepWorkflow, dropWorkflow, workflowLock, workflowHeld, startWorkflow, joinWorkflow, workflowStarted, workflowStepOf, workflowSpend, WORKFLOW_AGENT, handOf, planStates, toldEntry, SETTINGS_OFF, looserLeft, planSettings, settledStates, withoutSettings, memberGap, settingRows, keepWeights, dropWeights, dropAdd, answerSetting, cardSettings,
  libraryAsk, notAsked, NOT_LIBRARY, pickLoosens, skillAllowed, noteAllowed,
} from './core'
import { checkLine, renderBand, renderPane, sweepLine } from './views'
import { mcpProblem, mcpStates, serverList } from './mcp'
import { addMcps, moveInto, presetFrom, presetName, presetOf, withSwap } from './preset'

type $ = EngineInterface
type Result = ToolCallResult

const TOOL = 'mcp__sentinel__plan'
const PANE = 'sentinel'
const TAG = '[sentinel]'
const run = atom({ plugin: 'sentinel', key: 'run' } as const, emptyRun(), { shape: 'run-1' })
const view = atom({ plugin: 'sentinel', key: 'view' } as const, 'focus' as View, { shape: 'view-1' })
// The session's typed messages and the files Claude wrote. Apart from `run` because `run` goes to .sentinel/run.json and
// a typed message must not reach the project folder unless a quote uses it.
const said = atom({ plugin: 'sentinel', key: 'said' } as const, { messages: [], wrote: [] }, { shape: 'said-1' })
type Said = { messages: { text: string; at: string }[]; wrote: string[] }
// $.state doesn't outlive the process (a resume in a new one, a lost hooks worker), so `said` goes to the plugin's own
// store too, under the session's id, and a session that finds it empty reads it back from there.
// ponytail: the 10 latest sessions are kept; a session resumed after 10 others started can't quote what it typed before.
const SAID_SESSIONS = 10
type SaidKept = Record<string, { at: number; said: Said }>
const sessionId = ($: $) => Promise.resolve($.session.id()).catch(() => undefined)
const saidKept = async ($: $) => ((await $.store.get('said').catch(() => undefined)) ?? {}) as SaidKept
async function saidNow($: $): Promise<Said> {
  const s = await read($, said)
  if (s.messages.length || s.wrote.length) return s
  const id = await sessionId($)
  const back = id ? (await saidKept($))[id]?.said : undefined
  if (!back) return s
  await update($, said, x => (x.messages.length || x.wrote.length ? x : back))
  return read($, said)
}
async function keepSaid($: $, fn: (s: Said) => Said) {
  await saidNow($)
  await update($, said, fn)
  const id = await sessionId($)
  if (!id) return
  const all = { ...(await saidKept($)), [id]: { at: Date.now(), said: await read($, said) } }
  const latest = Object.entries(all).sort(([, a], [, b]) => b.at - a.at).slice(0, SAID_SESSIONS)
  await $.store.set('said', Object.fromEntries(latest)).catch(() => undefined)
}
// The overseers started in this session. An id stays after its agent ends, as its hand-back arrives later than its answer.
const overseers = atom({ plugin: 'sentinel', key: 'overseers' } as const, {}, { shape: 'overseers-1' })
// The running measurement of what 1% of the week costs. In the session's state, as a reload of the plugin keeps that
// and starts module variables over; per session, as another session's cost would skew it.
const watching = atom({ plugin: 'sentinel', key: 'watch' } as const, null as Watch | null, { shape: 'watch-1' })
// ponytail: the last 100 typed messages, so an older one can't be quoted. Raise it if long sessions miss quotes.
const MAX_SAID = 100
// ponytail: a file over 1 MB isn't copied, as run.json is written on every call and the engine refuses a write over 4 MiB.
const MAX_COPY = 1024 * 1024

const EDITS = new Set(['Edit', 'Write', 'NotebookEdit'])
// Bookkeeping tools: they neither move the work nor stall it.
const NEUTRAL = new Set(['TodoWrite', 'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet', 'TaskOutput', 'TaskStop', 'ToolSearch', 'EnterPlanMode'])

const SHELLS = new Set(['Bash', 'PowerShell'])
// A path inside a .sentinel folder, the project's or the one in the home folder.
const IN_SENTINEL = /(?:^|[\\/])\.sentinel(?:[\\/]|$)/i
// Defense-in-depth guard blocking obvious shell writes, deletes, and redirects targeting .sentinel/.
function mutatesSentinel(cmd: string): boolean {
  if (!/\.sentinel(?=[/\\'"\s`]|$)/i.test(cmd)) return false
  if (/(?:^|[^<&])>{1,2}\s*[^\n]*\.sentinel/i.test(cmd) || /\btee\b[^\n]*\.sentinel/i.test(cmd)) return true
  if (/\b(?:rm|mv|cp|dd|truncate|chmod|chown|ln|install|touch|mkdir|rmdir|unlink|shred|patch)\b/i.test(cmd)) return true
  if (/\b(?:sed|perl)\b[^\n|;]*-i/i.test(cmd)) return true
  if (/\b(?:Set-Content|Add-Content|Out-File|Remove-Item|Move-Item|Copy-Item|Clear-Content|Rename-Item|New-Item|del|erase)\b/i.test(cmd)) return true
  if (/\b(?:node|python3?|ruby|pwsh|powershell)\b/i.test(cmd) && /(?:writeFile|appendFile|rmSync|rmdirSync|unlinkSync|renameSync|copyFile|open\s*\([^)]*['"][wa]|unlink|rmtree|shutil|os\.remove|os\.rename|Path\([^)]*\)\.write_)/i.test(cmd)) return true
  return false
}

const now = () => new Date().toTimeString().slice(0, 5)

// The engine passes the model only the first 4096 characters of a tool's description.
export const DESCRIPTION = `Sentinel holds a signed-off plan as a state machine and keeps you to it.

After the user approves a plan (plan mode, or /sentinel lock), call "define" before editing anything:
- states, in order. Each has an id, a label, a check command that proves it done (bash from the project root; exit 0 means done) and the files it may edit (globs relative to the root). A state that only reads needs no check; one that only verifies lists no files. Write each check so it fails until the work is in: Sentinel runs it when the state starts and tells you if it passes already. Checks run again before the plan completes, so don't tie one to a branch or a temp file; if you must, set "once".
- A state handing over several branches or pull requests needs a check testing them together (git merge-tree --write-tree <a> <b> per pair); "mergeable" only compares with the base.
- loops: back edges you expect, such as ["verify", "service"] when a failing suite sends you back to fix code.
- source: where the plan is written (file and section), and a "ref" on each state to its details, so they survive compaction.
- group: for more than about 8 states, a group name on each, such as "auth" or "marking/runs". Keep a group's states together.
- title, problem, approach: plain lines for the state's task page, for someone who doesn't read code: a title under 8 words, the others a sentence or two.
- wait: "before" on a state the user OKs before you start (a design, a risky change): there, call "propose" with "intent" (what you will do); edits open once they answer. "after" on a state they review when done: advance asks them. Stop your turn only when the reply says to.
- needs: the ids of the states a state builds on. Without it, a state needs the one before it. List every state after its needs. States where neither needs the other can run at the same time, so their files must not overlap.

If part of the plan is done, list it all anyway: "start" is the first unfinished state (the checks before it must pass, or the lock is refused), a finished state without a check gets "evidence", and add the "decisions" already made (topic, choice, reason).
After /sentinel lock, define saves a draft the user checks and locks; stop and wait. For changes, "revise" takes "order" (every state id) and "states" with only the changed or new ones, each whole. States left out of order are dropped; other fields stay unless sent.

While the plan runs:
- "advance" runs the state's check and moves on only when it exits 0. Moving forward, give "outcome": what was done, in one or two plain sentences. Going back along a loop needs a reason in "evidence", and reopens that state and the states that need it.
- Edits outside the active state's files are refused. Add files with "amend" (files, reason).
- Don't ask the user about choices that aren't breaking. Pick what the codebase and common practice support, record it with "decide" (topic, choice, reason), and go on.
- Breaking means: a public API or exported signature changes, a schema or data migration the plan didn't include, deleting user data, a new dependency, or auth, permissions, secrets, CI or deploy config. For those, call "escalate" with kind "breaking" and a reason, then ask the user one question.
- You may fix files of done states; advance then runs their checks too.
- Only the user skips a state or closes the plan: when they ask in the chat, call "skip" (to, reason) or "finish" (reason; no final checks).
- When stuck, follow Sentinel's note. "escalate" with kind "stuck" opens after two notes; "blocked" opens at once, for work waiting on something outside. "status" shows where you are.
- With parallel states on, Sentinel names the states ready beside yours. Give each a "brief" (to, brief): Sentinel starts a member agent in a worktree of the project as it is then, editing only that state's files.

When the user asks for a flow (states reused in plans), send "flow" (name, description, states, when); they save it. To change a Library setting they ask for, send "library" (command, quote); define's "preset" picks one for the plan.`

const LOCK = `${TAG} The user signed off the plan we're working from. Call ${TOOL} with action "define" for it. If part of it is already done, list the finished states too and set "start" to the first unfinished one. Add the decisions already made, where the plan is written ("source"), a "ref" for each state, and a plain title, problem and approach for each state (they read these on its task page). The user checks the draft before it locks, so stop after define.`

export const SCHEMA = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['define', 'revise', 'advance', 'brief', 'propose', 'skip', 'finish', 'amend', 'decide', 'escalate', 'map', 'status', 'flow', 'library'] },
    command: { type: 'string', description: 'library: command after /sentinel (on|off <name>, weight light|standard|thorough, preset <name>|none|new|move, mcp add|drop <server>, flow discard, plus preset|everywhere); or library|preset|mcp to list' },
    quote: { type: 'string', description: "library, or define with a loosening preset: exact words from user's last message naming the change (and preset/everywhere if scoped)" },
    preset: { type: 'string', description: 'define: preset name or none; needs reason (or quote if loosening)' },
    order: { type: 'array', items: { type: 'string' }, description: 'revise: all state ids in order (while live, only adds states after active)' },
    title: { type: 'string', description: 'define: plan name' },
    states: {
      type: 'array',
      description: 'define/revise/flow states in order; flow tags: {{state.id}}, {{state.label}}, {{state.files}}, {{plan.title}}',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          label: { type: 'string' },
          check: { type: 'string', description: 'shell command; exit 0 means done' },
          files: { type: 'array', items: { type: 'string' }, description: 'editable globs' },
          parts: { type: 'array', items: { type: 'string' }, description: 'leaf system map part ids this state builds' },
          skills: { type: 'array', items: { type: 'string' }, description: 'skills this state calls (plugin:skill); fixed at lock' },
          workflow: { type: 'object', description: 'with workflows switch on: { agents, model, why } for read-only parallel fan-out; step lists no files; fixed at lock', properties: { agents: { type: 'number' }, model: { type: 'string' }, why: { type: 'string' } } },
          ref: { type: 'string', description: 'reference (doc section or plan step)' },
          asked: { type: 'array', items: { type: 'string' }, description: 'exact quotes (>=5 words or whole message) from approved plan or user messages' },
          added: { type: 'string', description: 'one-sentence reason if no quote asks for this state' },
          evidence: { type: 'string', description: 'prior done states: proof it is done' },
          group: { type: 'string', description: 'group path (e.g. a/b)' },
          title: { type: 'string', description: 'plain task title (<8 words)' },
          problem: { type: 'string', description: 'plain summary of problem (1-2 sentences)' },
          approach: { type: 'string', description: 'plain summary of approach (1-2 sentences)' },
          once: { type: 'boolean', description: 'run check at advance only, not at final checks' },
          wait: { type: 'string', enum: ['before', 'after'], description: 'user OK before starting or after finishing' },
          needs: { type: 'array', items: { type: 'string' }, description: 'dependency state ids (defaults to previous state)' },
        },
        required: ['id', 'label'],
      },
    },
    start: { type: 'string', description: 'define: first unfinished state id' },
    name: { type: 'string', description: 'flow: lowercase id ([a-z0-9-])' },
    description: { type: 'string', description: 'flow: one-line summary' },
    when: {
      type: 'object',
      description: 'flow: auto-insert rule',
      properties: { at: { type: 'string', enum: ['start', 'end', 'before', 'after'] }, files: { type: 'array', items: { type: 'string' } } },
      required: ['at'],
    },
    source: { type: 'string', description: 'define: where plan is written' },
    skills: { type: 'array', items: { type: 'string' }, description: 'define: plan-wide allowed skills (plugin:skill); fixed at lock' },
    decisions: {
      type: 'array',
      description: 'define: prior decisions',
      items: { type: 'object', properties: { topic: { type: 'string' }, choice: { type: 'string' }, reason: { type: 'string' } }, required: ['topic', 'choice'] },
    },
    loops: { type: 'array', items: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 2 }, description: 'define: [from, to] back edges' },
    to: { type: 'string', description: 'advance/brief/skip: target state id or "done"' },
    brief: { type: 'string', description: 'brief: member agent task and guidance' },
    agent: { type: 'string', description: 'brief: agent file name' },
    model: { type: 'string', description: 'brief: member model name' },
    intent: { type: 'string', description: 'propose: plain intent for user approval' },
    evidence: { type: 'string', description: 'advance: proof for no-check state or loop reason' },
    outcome: { type: 'string', description: 'advance: 1-2 plain sentences on what finished' },
    files: { type: 'array', items: { type: 'string' }, description: 'amend: files to add; flow start/close instruction: matching globs' },
    text: { type: 'string', description: 'flow: instruction text (in place of states)' },
    at: {
      type: 'string', enum: ['draft', 'start', 'close', 'final', 'always'],
      description: 'flow instruction moment',
    },
    // Listed so the engine passes it as a list: a top-level field the schema leaves out arrives as Claude's text.
    settings: {
      type: 'array',
      description: 'define/revise with state-settings on: per-plan { weight } or { name, on } overrides with why or quote',
      items: {
        type: 'object',
        properties: {
          weight: { type: 'string', enum: ['light', 'standard', 'thorough'] },
          name: { type: 'string' },
          on: { type: 'boolean' },
          why: { type: 'string' },
          quote: { type: 'string' },
        },
      },
    },
    depth: {
      type: 'array',
      description: 'define: depth-before-size choices; set on for recommended defaults',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'tick id (not "none")' },
          on: { type: 'boolean', description: 'default ticked' },
          text: { type: 'string', description: 'one-line choice' },
          ask: { type: 'string', enum: ['expert', 'raw', 'methods', 'proof'], description: 'depth question' },
          state: { type: 'string', description: 'optional state id dropped if unticked' },
        },
        required: ['id', 'text'],
      },
    },
    points: {
      type: 'array',
      description: 'define/revise (draft): user requests mapped to states or left reason',
      items: {
        type: 'object',
        properties: {
          said: { type: 'string', description: 'exact user quote' },
          states: { type: 'array', items: { type: 'string' }, description: 'delivering state ids' },
          left: { type: 'string', description: 'one-line omission reason' },
        },
        required: ['said'],
      },
    },
    system: {
      type: 'object',
      description: 'define/revise/map: system map parts, lines, and actors merged into .sentinel/system.json',
      properties: {
        name: { type: 'string', description: 'map name (if unset)' },
        parts: {
          type: 'array',
          description: 'parts in system (leaf or parent group, or kind "outside" with evidence)',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: 'id ([a-z0-9_-])' },
              name: { type: 'string' },
              parent: { type: 'string', description: 'parent part id' },
              desc: { type: 'string', description: 'one-line summary' },
              files: { type: 'array', items: { type: 'string' }, description: 'globs from root' },
              kind: { type: 'string', enum: ['outside'] },
              evidence: { type: 'object', description: 'outside only: {seen:[{file,text}]}, {said}, or {guess}' },
              where: { type: 'string', description: 'outside host/runtime' },
            },
            required: ['id', 'name'],
          },
        },
        lines: { type: 'array', description: 'connections between parts/actors', items: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' }, says: { type: 'string' } }, required: ['from', 'to', 'says'] } },
        actors: { type: 'array', description: 'external users or systems', items: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, desc: { type: 'string' } }, required: ['id', 'name'] } },
      },
    },
    area: { type: 'string', description: 'status: part id to inspect' },
    drop: { type: 'array', items: { type: 'string' }, description: 'map: unbuilt Claude-drawn part ids to remove (needs reason)' },
    redraw: { type: 'array', items: { type: 'string' }, description: 'map: part/area ids reread per user ask' },
    check: { type: 'string', description: 'amend: new check command' },
    reason: { type: 'string', description: 'amend/decide/escalate/skip/finish/map/define(preset): reason' },
    topic: { type: 'string', description: 'decide: topic' },
    choice: { type: 'string', description: 'decide: choice' },
    skip: { type: 'string', description: 'decide: comma-separated told instruction names to skip (with reason and optional to)' },
    kind: { type: 'string', enum: ['breaking', 'stuck', 'blocked'], description: 'escalate kind' },
  },
  required: ['action'],
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    sessionAt = await $.clock.now().catch(() => Date.now())
    await $.tool.register({ name: 'plan', description: DESCRIPTION, inputSchema: SCHEMA, isDeferred: false })
    await $.command.register({
      name: 'sentinel',
      description: 'Sentinel plan pane. /sentinel help lists every command and what it does.',
      argumentHint: `[${COMMANDS.flatMap(([, rows]) => rows.map(([use]) => use)).filter(Boolean).join('|')}]`,
    })
    // Final checks and check runs a lost session left showing are over.
    await change($, r => (r.sweep || r.checking ? { ...r, sweep: undefined, checking: undefined } : r))
    void libraryView($).catch(() => undefined)
    void lookAll($).catch(() => undefined)
    tick?.cancel()
    tick = $.clock.every(60_000, () => void overseerLook($).catch(() => undefined))
    // A new session starts empty; say so when the project holds an unfinished plan.
    void after($).then(async () => {
      const r = await read($, run)
      const s = r.plan ? undefined : await saved($)
      const k = s || r.plan || keptDraft(r) ? undefined : await savedDraft($)
      if (s) $.ui.status(`"${s.plan!.title}" unfinished · /sentinel resume`)
      else if (k) $.ui.status(`${k.draft ? `"${k.draft.plan?.title}" draft` : k.held ? `"${k.held.title}" unsigned` : 'A sign-off'} kept · /sentinel resume`)
    })
    return next(e)
  })

  // The Library's draft and always instructions reach Claude as one section of the system prompt.
  on('prompt.compose', async ($, e, next) => {
    const res = await next(e)
    const text = await promptSection($)
    return text ? { sections: [...res.sections, { id: 'sentinel:library', text, scope: 'session' as const }] } : res
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'sentinel' }, async ($, e) => {
    const arg = e.args.trim().toLowerCase()
    // What changes the plan is the user's alone: typed at the prompt, sent through Remote Control or run headless
    // (claude -p), never run by the model or another plugin. The engine stamps every run's origin; only the test kit
    // leaves it out.
    const by = (e.origin as { kind?: string } | undefined)?.kind
    if (/^(lock|reset|pause|resume|skip|finish|hands-free|approve-all|fine\b|redraw\b|parallel\s|add\s|drop\s|flow\s|on\s|off\s|weight\s|trust\s|mcp\s|preset\s|source)/.test(arg) && !['composer', 'bridge', 'sdk'].includes(by ?? '')) {
      return { text: `Only the user runs /sentinel ${arg.split(/\s/)[0]}, typed at the prompt.` }
    }
    if (arg === 'source') return { text: sourceText(summarize(await read($, run))) }
    const locking = /^lock(?:\s+(.+))?$/.exec(arg)
    if (locking) {
      const r = await read($, run)
      // The ids after lock are the draft's depth answers to tick, and none ticks none. Without ids, the ticked ones go in.
      const picked = locking[1] === 'none' ? [] : locking[1]?.split(/\s+/)
      if (r.draft) return { text: await lockNow($, picked) }
      if (picked) return { text: 'There is no draft to lock yet. Tick its depth answers with the /sentinel lock that locks it.' }
      await change($, x => ({ ...x, ...freshCount(x, new Date().toISOString()), signedOff: true, review: true, held: undefined }))
      // A define the model sent before the sign-off becomes the draft as it is. One that starts partway needs the
      // checks of its earlier states run, so the model sends that one again.
      const held = r.held && !priorChecks(r.held).length ? await planCall($, r.held) : undefined
      if (held && held.deny === undefined) {
        const states = (await read($, run)).draft?.plan?.states
        const apart = states && (await parallelOn($)) ? [untestedNote(states), lineNote(states)].flatMap(n => n?.replace('[sentinel] ', '\n') ?? []).join('') : undefined
        return { text: `Signed off. The plan the model sent before is the draft now. Review it from the band above the prompt or with /sentinel, then lock it.${apart ?? ''}` }
      }
      const why = held ? `\nThe define you sent before the sign-off was refused: ${held.deny}`
        : r.held ? '\nThe define you sent before the sign-off starts partway, so send it again: Sentinel runs the checks of the states before its start.' : ''
      later($, LOCK + (await quoteNote($)) + why)
      return { text: 'Signed off. The model drafts the plan next. Review it from the band above the prompt or with /sentinel, then lock it.' }
    }
    if (arg === 'reset') {
      await change($, () => emptyRun())
      await $.fs.write(await runFile($), JSON.stringify(emptyRun())).catch(() => undefined)
      await $.fs.write(await draftFile($), '{}').catch(() => undefined)
      lastDraft = undefined
      slowSaid.clear()
      ownTasks.clear()
      repoRoots.clear()
      mcpFine = undefined
      hint = undefined
      void after($)
      return { text: 'Sentinel plan cleared.' }
    }
    if (arg === 'parallel' || arg.startsWith('parallel ')) return { text: await setParallel($, arg.slice(8).trim()) }
    if (arg === 'pause') return { text: await pause($) }
    // approve-all is the older name.
    const free = /^(hands-free|approve-all)( off)?$/.exec(arg)
    if (free) {
      if (!isLive(await read($, run))) return { text: 'No plan is running.' }
      await setFree($, !free[2])
      return { text: !free[2] ? 'Hands-free: Claude makes the calls that would wait for you, and the dashboard lists them under Decided without asking you. /sentinel hands-free off takes it back.' : 'Hands-free is off. Claude asks you again.' }
    }
    if (arg === 'resume') return { text: await resume($) }
    if (arg === 'browser') return { text: await openBrowser($) }
    if (arg.startsWith('skip ')) return { text: await skipNow($, e.args.trim().slice(5).trim()) }
    if (arg === 'fine' || arg.startsWith('fine ')) return { text: await fineNow($, arg.slice(4).trim()) }
    if (arg === 'redraw' || arg.startsWith('redraw ')) return { text: await askRedraw($, arg.slice(6).trim()) }
    if (arg === 'finish' || arg.startsWith('finish ')) return { text: await finishNow($, e.args.trim().slice(6).trim()) }
    const lib = await libraryCommand($, e.args)
    if (lib !== undefined) return { text: lib }
    if (arg.startsWith('add ')) return { text: await addNow($, e.args.trim().slice(4).trim()) }
    if (arg.startsWith('drop ')) {
      const as = e.args.trim().slice(5).trim()
      return { text: await changeDraft($, held => dropFlow(held, as), `Took ${as} out of the draft.`) }
    }
    if (arg === 'help') return { text: helpText() }
    if (arg && !(VIEWS as string[]).includes(arg)) return { text: `Sentinel has no /sentinel ${arg}, or it needs more after it. /sentinel help lists the commands.` }
    if ((VIEWS as string[]).includes(arg)) await update($, view, () => arg as View)
    if (arg === 'system') await lookAll($).catch(() => undefined)
    // Bare /sentinel shows what needs you: a draft to check, or a stuck run.
    await openPane($, !arg && needsYou(await read($, run)))
    return { text: arg === 'system' && mapFault ? faultText() : 'Sentinel pane open.' }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const r = await read($, run)
    const band = e.props.hasSurvey ? undefined : renderBand($.ui.resolve(e), summarize(r, looked), {
      open: focus => void openPane($, focus),
      system: () => void update($, view, () => 'system').then(() => lookAll($)).then(() => openPane($, false)),
      lock: () => void lockNow($),
      keep: id => void keepNow($, id),
      takeOut: id => void takeOut($, id).then(t => $.ui.toast(`Sentinel: ${t}`)),
      setRow: (id, keep) => void answerRow($, id, keep).then(t => (t ? $.ui.toast(`Sentinel: ${t}`) : undefined)),
      wfRow: (id, keep) => void answerWorkflow($, id, keep, draftKey(r)).then(t => (t ? $.ui.toast(`Sentinel: ${t}`) : undefined)),
      resume: () => void resume($),
      answer: () => void answerNow($),
      asking: stopOpen !== undefined,
      closed: closedAsk?.ask.question.split('\n')[0],
      answerClosed: () => void answerClosed($),
      saveFlow: scope => void keepFlow($, scope).then(t => $.ui.toast(`Sentinel: ${t}`)),
      discardFlow: () => void flowCommand($, 'discard').then(t => $.ui.toast(`Sentinel: ${t}`)),
    })
    return band ?? next(e)
  })

  // Another plugin's after-edit note (impeccable's design findings, say) steers Claude away from the plan, so while one
  // runs the note is held unless it names a skill the state may use or a plugin the user named. It goes in the plan
  // log. Start-up and prompt-time notes, and a Stop hook's reason, are left alone.
  // ponytail: the engine doesn't say which plugin a note came from; only a [name@n] tag in its text names it.
  on('prompt.attachment', async ($, e, next) => {
    if (e.origin.kind !== 'hook' || !['PostToolUse', 'PostToolUseFailure'].includes(e.origin.event)) return next(e)
    const r = await read($, run)
    if (!isLive(r)) return next(e)
    const id = (e.agentId !== undefined ? await memberOf($, r, e.agentId) : undefined) ?? r.active
    if (noteAllowed(r, id, e.text, (await saidNow($)).messages.map(m => m.text))) return next(e)
    const from = /\[([\w.-]+)@\d+\]/.exec(e.text)?.[1]
    const text = `Held ${from ? `${from}'s` : 'a'} ${e.origin.event} note: ${e.text.replace(/\s+/g, ' ').slice(0, 200)}`
    await change($, x => ({ ...x, log: [...x.log, { t: now(), icon: '⊘', tone: 'dim' as const, text }] }))
    return { text: null }
  })

  // Sentinel's own question. The engine skips the hook that asks, so the one below, which is a hook of its own, is what
  // lets the dashboard answer it and close the dialog. Claude's questions and every other call go through untouched.
  on('tool.call', { tool: 'AskUserQuestion' }, async ($, e, next) => {
    const qs = (e as unknown as { questions?: { question: string }[] }).questions
    if (stopOpen === undefined || qs?.length !== 1 || qs[0]!.question !== stopOpen) return next(e)
    return (await asked($, e as Args<'tool.call'>, next as unknown as Next<'tool.call'>, '', 'sentinel'))[0]
  })

  on('tool.call', async ($, e, next) => {
    const tool = String(e.tool)
    const input = e as unknown as Record<string, unknown>
    // A file Claude wrote doesn't count as a source, so every attempt counts, by any agent, plan or no plan. An attempt
    // that fails only costs the file its place.
    // ponytail: only these tools are seen; a Bash redirect into the file isn't.
    if (EDITS.has(tool)) {
      const file = String(input.file_path ?? input.notebook_path ?? '')
      const key = pathKey(await $.session.root(), file)
      if (file) await keepSaid($, s => (s.wrote.includes(key) ? s : { ...s, wrote: [...s.wrote, key] }))
    }
    // Sentinel's own check runs stay out of the ledger, as does its stop of a check left in the background. Only those
    // calls: a member's own calls may carry Sentinel's origin too, since Sentinel spawned it.
    if (next.origin.plugin === $.plugin.name && ((tool === 'Bash' && input.description === CHECK) || tool === 'TaskStop')) return next(e)
    if (tool === TOOL) {
      if (e.agentId === undefined) return planCall($, input as unknown as PlanInput, false, next.signal)
      // A subagent reads the plan and never moves it; its call stays out of the ledger.
      if (input.action !== 'status') return { deny: `Only the main conversation moves the plan. A subagent may call ${TOOL} with action "status"; report what you did to the agent that started you.` }
      return { result: act(await read($, run), input as unknown as PlanInput, now()).text }
    }
    if (tool === 'ExitPlanMode') return signOff($, await next(e))
    if (EDITS.has(tool)) {
      const root = await $.session.root()
      const key = pathKey(root, String(input.file_path ?? input.notebook_path ?? ''))
      const home = await sentinelDir($, 'personal')
      // Any preset's, too, whether this project uses it or not.
      const presets = home ? `${pathKey(root, `${home}/presets`)}/` : undefined
      const inPreset = presets && key.startsWith(presets) && /^[^/]+\/library\.json$/.test(key.slice(presets.length))
      if (inPreset || [`${root}/.sentinel`, ...(home ? [home] : [])].some(d => pathKey(root, `${d}/library.json`) === key)) {
        return { deny: `The Library's switches are the user's. They change them on the Library page or with /sentinel commands. When they ask you for a change, call ${TOOL} with action "library", the command and their words.` }
      }
      if (relPath(root, String(input.file_path ?? input.notebook_path ?? ''))?.toLowerCase() === PARALLEL_FILE) {
        return { deny: "Parallel states are the user's choice. They turn them on or off with /sentinel parallel on or /sentinel parallel off." }
      }
      const dotSentinel = pathKey(root, `${root}/.sentinel`)
      const homeDir = home ? pathKey(root, home) : undefined
      if (key === dotSentinel || key.startsWith(`${dotSentinel}/`) || (homeDir && (key === homeDir || key.startsWith(`${homeDir}/`)))) {
        return { deny: "Sentinel's files in .sentinel/ are managed by Sentinel and the user. Do not edit them directly." }
      }
    }
    if (SHELLS.has(tool) && mutatesSentinel(String(input.command ?? ''))) {
      return { deny: "Sentinel's files in .sentinel/ cannot be modified from the shell. Use Sentinel's commands or plan tool instead." }
    }
    const r = await read($, run)
    if (!isLive(r) || NEUTRAL.has(tool)) return tool === 'AskUserQuestion' ? (await ask($, e, next))[0] : next(e)
    // Subagents get the scope guard only; their calls would drown the main loop's health window.
    const sub = e.agentId !== undefined

    // A workflow runs in a step the user approved one for, or once they name one. A helper's call is checked against
    // its own step, as its skills are. Its agents tie to the step through this call's id (agent.spawn below).
    if (tool === 'Workflow' && r.library?.on.includes(WORKFLOWS)) {
      const id = (sub ? await memberOf($, r, e.agentId!) : undefined) ?? r.active!
      const held = workflowHeld(r, id, (await saidNow($)).messages.map(m => m.text))
      if (held) {
        await change($, x => ({ ...x, log: [...x.log, { t: now(), icon: '⊘', tone: 'warn' as const, text: `Held a Workflow call in ${id}` }] }))
        return sub ? { deny: held } : record($, { deny: held }, { kind: 'look', label: 'Workflow', denied: true })
      }
      await change($, x => startWorkflow(x, id, String(input.tool_use_id ?? '')))
      // A helper's goes on through its own lane below.
      if (!sub) return record($, await next(e), { kind: 'look', label: 'Workflow' })
    }

    // A skill runs when the plan lists it for the state, or the user named it. A helper's is checked against its own
    // state. A /skill the user types never comes through here.
    if (tool === 'Skill') {
      const name = String(input.skill ?? '')
      const id = (sub ? await memberOf($, r, e.agentId!) : undefined) ?? r.active
      if (!skillAllowed(r, id, name, (await saidNow($)).messages.map(m => m.text))) {
        await change($, x => ({ ...x, log: [...x.log, { t: now(), icon: '⊘', tone: 'warn' as const, text: `Held the skill ${name}` }] }))
        const deny = `Sentinel holds the skill "${name}": the plan doesn't list it for this state and the user hasn't named it. Go on without it. If the state can't, say so in your reply and stop; they allow it by naming it.`
        return sub ? { deny } : record($, { deny }, { kind: 'look', label: `Skill ${name}`, denied: true })
      }
    }

    if (EDITS.has(tool)) {
      const file = String(input.file_path ?? input.notebook_path ?? '')
      const root = await $.session.root()
      const rel = relPath(root, file)
      const own = sub ? await memberOf($, r, e.agentId!) : undefined
      const wf = sub ? workflowStepOf(r, e.agentId) : undefined
      if (rel === undefined) {
        if (own) {
          await lane($, r, e.agentId!, { label: `${tool} ${file} (refused)` })
          return { deny: `You work on ${own} in .claude/worktrees/${r.running![own]!.name}/. Edit files there, not outside the project.` }
        }
        if (wf) {
          await lane($, r, e.agentId!, { label: `${tool} ${file} (refused)` })
          return { deny: `You are an agent of ${wf}'s workflow and only read: you cannot edit files outside the project.` }
        }
        if (!sub) {
          const hold = notYet(r)
          if (hold) return record($, { deny: hold }, { kind: 'edit', label: `${tool} ${file}`, file, denied: true, why: `${file} (${stateOf(r)?.id} waits for your OK)` })
          const userHome = (await $.env.get('HOME').catch(() => undefined)) || (await $.env.get('USERPROFILE').catch(() => undefined))
          const resolved = userHome && file.startsWith('~/') ? `${userHome}/${file.slice(2)}` : file
          const key = pathKey(root, resolved)
          const homeKey = userHome ? pathKey(root, userHome) : undefined
          const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
          const allowed = !!homeKey && (key.startsWith(`${homeKey}/.claude/plans/`) || new RegExp(`^${escRe(homeKey)}/\\.claude/projects/[^/]+/memory/`).test(key))
          if (allowed) {
            await change($, touched)
            return next(e)
          }
        }
        const why = `${file} is outside the project (${root}). Sentinel blocks edits outside the project while a plan is running. Pause with /sentinel pause if you need to edit elsewhere.`
        if (sub) {
          await lane($, r, e.agentId!, { label: `${tool} ${file} (refused)` })
          return { deny: why }
        }
        return record($, { deny: why }, { kind: 'edit', label: `${tool} ${file}`, file, denied: true, why: `${file} is outside the project` })
      }
      // A member works on its own state in its own worktree, and so does any helper it starts there.
      const member = memberByFile(r, file)
      const scope = own && own !== member
        ? `You work on ${own} in .claude/worktrees/${r.running![own]!.name}/. Edit ${rel} there.`
        : outOfScope(r, rel, root, member ?? wf ?? r.active)
      // The main conversation may fix a done state's files; advance runs that state's check again.
      // ponytail: its helpers may not, as their calls stay out of the ledger that advance reads.
      const fix = scope && !sub && !member ? fixOf(r, rel, root) : undefined
      const hold = !own && !member ? notYet(r) : undefined
      const why = hold || (fix ? undefined : scope)
      if (why && sub) {
        await lane($, r, e.agentId!, { label: `${tool} ${rel} (refused)` })
        return { deny: why }
      }
      if (why) return record($, { deny: why }, { kind: 'edit', label: `${tool} ${rel}`, file: rel, denied: true, ...(hold ? { why: `${rel} (${stateOf(r)?.id} waits for your OK)` } : {}) })
      if (sub) {
        // A helper of the main conversation edits the main checkout: the visit's snapshot comes first, and its edit counts
        // for the kept review and the rerun. It stays out of the calls, so the health window doesn't see it.
        const helper = !own && !member
        if (helper) await snapStart($)
        const ran = await next(e)
        const ok = !ran.isError && ran.deny === undefined
        if (helper && ok) await change($, x => helpedBy(x, rel))
        await lane($, r, e.agentId!, { label: `${tool} ${rel}`, file: ok ? rel : undefined })
        return ran
      }
      // A visit the user locked with /sentinel lock has no snapshot yet: it is taken before the first edit.
      await snapStart($)
      // A file already edited in this state: its last version stands for "before", so it is read once, after the edit.
      // ponytail: a Bash change between two edits goes unseen as a version; read before every edit if loops get missed.
      const before = visitOf(r).findLast(c => c.file === rel && c.ver !== undefined)?.ver ?? (await hashOf($, file))
      const ran = await next(e)
      const ok = !ran.isError && ran.deny === undefined
      return record($, ran, { kind: 'edit', label: `${tool} ${rel}`, file: rel, before, ver: ok ? await hashOf($, file) : undefined, ...(fix && { fix }) })
    }

    if (sub) {
      const ran = await next(e)
      // A member's background shell or monitor: its hand-back waits until that is done.
      const task = (ran.result as { backgroundTaskId?: unknown; taskId?: unknown } | undefined)
      const id = tool === 'Bash' ? task?.backgroundTaskId : tool === 'Monitor' ? task?.taskId : undefined
      if (typeof id === 'string' && (await memberOf($, r, e.agentId!))) {
        bgBy.set(id, e.agentId!)
        firstSeen.set(id, await clockMs($))
      }
      await lane($, r, e.agentId!, { label: tool === 'Bash' ? `Bash ${String(input.command ?? '')}`.slice(0, 80) : lookLabel(tool, input) })
      return ran
    }

    if (tool === 'AskUserQuestion') {
      const questions = input.questions as { question?: string }[] | undefined
      const q = questions?.[0]?.question ?? 'question'
      if (r.handsFree) {
        return record($, { deny: `Sentinel holds this question. ${HANDS_FREE}` }, { kind: 'ask', label: q, denied: true })
      }
      // A user who typed in the last ASK_MS is most likely still there to answer.
      if (await typedLately($)) {
        const [ran, label] = await ask($, e, next, q)
        return record($, ran, { kind: 'ask', label })
      }
      // After an escalation, or in a state that needs the user's OK, the question goes through.
      if (r.askToken > 0 || waitOf(stateOf(r))) {
        await change($, x => ({ ...x, askToken: Math.max(0, x.askToken - 1), quiet: false }))
        const [ran, label] = await ask($, e, next, q)
        return record($, ran, { kind: 'ask', label })
      }
      return record($, {
        deny: `The plan is signed off and no breaking change was declared, so Sentinel holds this question. Pick what the codebase and common practice support, record it with ${TOOL} action "decide", and continue. If this really is breaking (public API, schema, deleting data, new dependency, auth, CI or deploy config), call "escalate" with kind "breaking" first.`,
      }, { kind: 'ask', label: q, denied: true })
    }

    if (tool === 'Bash') {
      const cmd = String(input.command ?? '')
      const check = stateOf(r)?.check
      // The check as written, run from the project root, can stand in for advance's own run. The shell may sit elsewhere.
      const here = check !== undefined && sameText(cmd, check) && dirKey(await $.session.cwd().catch(() => '')) === dirKey(await $.session.root())
      const t0 = await clockMs($)
      const ran = await next(e)
      if (ran.deny !== undefined) return ran
      if (check !== undefined && sameCommand(cmd, check) && !input.run_in_background && !unfinished(ran)) {
        return record($, ran, { kind: 'check', label: cmd, pass: passed(ran), ...failSig(ran.text ?? ''), tail: tailOf(ran.text ?? ''), ...(here && { touches: r.touches ?? 0 }), ms: (await clockMs($)) - t0 })
      }
      return record($, ran, { kind: 'look', label: `Bash ${cmd}`.slice(0, 80), fp: lookPrint('Bash', { command: cmd }, ran.text ?? '') })
    }

    const ran = await next(e)
    return record($, ran, { kind: 'look', label: lookLabel(tool, input), fp: lookPrint(tool, input, ran.text ?? '') })
  }).catch(async ($, e, next) => {
    if (next.called) return next(e)
    // With a plan running, or no run file to read, every call is held. With none running, only what reaches Sentinel's
    // own files is: the plan tool, and an edit or shell command on .sentinel/.
    const tool = String(e.tool)
    const input = e as unknown as Record<string, unknown>
    const live = await read($, run).then(isLive, () => true)
    const sentinels = tool === TOOL
      || (EDITS.has(tool) && IN_SENTINEL.test(String(input.file_path ?? input.notebook_path ?? '')))
      || (SHELLS.has(tool) && mutatesSentinel(String(input.command ?? '')))
    if (live || sentinels) {
      return { deny: 'Sentinel hit an internal error while checking this tool call and blocked it to fail safe. Retry or run /sentinel status.' }
    }
    return next(e)
  })

  // Keep going when the model stops mid-plan, at most AUTO_CAP times without a state change.
  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      turning = true
      backBusy = false
      turns++
      lastTurnAt = turnAt
      turnAt = Date.now()
      void after($)
    }
    return next(e)
  })

  // What is still in flight when a conversation stops: background shells, monitors and agents, and timers that wake
  // it. They answer into it by themselves, so it is not pushed on.
  on('classic.Stop', async ($, e, next) => {
    seen('', await clockMs($), e.background_tasks, e.session_crons)
    return next(e)
  })
  on('classic.SubagentStop', async ($, e, next) => {
    seen(e.agent_id, await clockMs($), e.background_tasks)
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      turning = false
      stoppedByUser = e.reason === 'aborted'
      // A big run's write held back goes now: the session may end before its second is up.
      heldWrite?.()
    }
    const done = await next(e)
    // A helper agent's turn ends: its lane is done until another call of it. A member's work gets checked and brought back.
    if (e.agentId !== undefined) {
      await change($, r => laneDone(r, e.agentId!))
      if ((await read($, overseers))[e.agentId]) {
        await overseerAnswered($, e.agentId, e.isAborted ? '' : e.answer)
        return done
      }
      const r = await read($, run)
      const member = memberByAgent(r, e.agentId)
      if (member) void handBack($, member, e.answer).catch(() => undefined)
      else {
        // A helper is in. A member that stopped while its helpers worked gets checked once the last of them is in.
        const parent = await memberOf($, r, e.agentId)
        const answer = parent ? r.running?.[parent]?.answer : undefined
        if (answer !== undefined) void handBack($, parent!, answer, e.agentId).catch(() => undefined)
      }
      void after($)
      return done
    }
    // A hint from the dashboard that no tool result carried starts the next turn, in place of auto-continue. One sent
    // before the user stopped the turn is dropped with it.
    const h = takeHint()
    if (e.reason === 'aborted' || (!h && e.reason !== 'answer')) {
      backBusy = false
      void after($)
      return done
    }
    if (h) {
      tell($, h)
      return done
    }
    // Background agents answer into this conversation by themselves. A failed list counts as none. Other background
    // work holds the push for HOLD_MS at most; past that the push names it, and a check comes once all of it is past.
    const looks = await read($, overseers)
    // The Stop input lists a running overseer too, and it holds nothing up. Its id there may not be the agent's.
    const live = (flight('')?.tasks ?? []).filter(t => !looks[t.id] && !Object.values(looks).some(l => t.what === `overseer ${l.state}`.slice(0, 80)))
    const held = holding(live, await clockMs($))
    const busy = !!held.length || (await agentsAtWork($))
    backBusy = busy
    void after($)
    // A workflow's result wakes the conversation by itself, so no timer waits on it.
    if (held.length && !held.some(t => t.wf)) {
      const at = turns
      $.clock.after(heldTill(held, await clockMs($)), () => void (async () => {
        if (turns !== at || turning) return
        // Past HOLD_MS a shell or a monitor no longer counts as work: a server or a watcher never ends.
        backBusy = await agentsAtWork($)
        void after($)
        if (!backBusy) await push($, false, held)
      })().catch(() => undefined))
    }
    await push($, busy, live.filter(t => !held.includes(t)))
    return done
  })

  // Tokens: every model response, the main conversation's and its subagents', while a plan is under way.
  on('turn.step', async function* ($, e, next) {
    const res = yield* next(e)
    if (res.usage) spent($, res.usage, e.effort, e.agentId)
    return res
  })

  // A workflow agent starting while a plan runs: tied to its run and step, held to the step's approved count and model,
  // and told it only reads. The count and the place are taken in one change, so agents starting at once can't pass it.
  let wfKeys = 0
  on('agent.spawn', async ($, e, next) => {
    if (!e.workflow) return next(e)
    const r = await read($, run)
    if (!isLive(r) || !r.library?.on.includes(WORKFLOWS)) return next(e)
    const key = `a${++wfKeys}`
    const got: { j?: ReturnType<typeof joinWorkflow> } = {}
    await change($, x => (got.j = joinWorkflow(x, { call: e.tool_use_id, runId: e.workflow!.runId, model: e.model, key })).run)
    const j = got.j!
    if (j.deny) return { deny: j.deny }
    // Moved to the approved model: said once per run for each model asked, or for none named.
    const moved = j.capped && j.model !== e.model ? `In ${j.state}'s workflow ${e.workflow.runId}, an agent that ${e.model ? `asked for ${e.model}` : 'named no model'} runs on ${j.model}` : undefined
    if (moved) await change($, x => (x.log.some(l => l.text === moved) ? x : { ...x, log: [...x.log, { t: now(), icon: '↓', tone: 'warn' as const, text: moved }] }))
    const ran = await next({ ...e, ...(j.model ? { model: j.model } : {}), ...(j.capped ? { prompt: `${e.prompt}\n\n${WORKFLOW_AGENT(j.state)}` } : {}) })
      .catch((err: unknown) => ({ deny: err instanceof Error ? err.message : String(err) }))
    await change($, x => workflowStarted(x, key, ran.deny === undefined ? ran.agentId : undefined, ran.deny === undefined ? ran.model : undefined))
    return ran
  }).catch(($, e, next) => (next.called ? next(e) : e.workflow ? { deny: 'Sentinel hit an internal error while checking this workflow agent and held it to fail safe.' } : next(e)))

  // A prompt the person typed answers what waits on them and resets the auto-continue count. In the turn it starts, the
  // model may skip a state they asked to skip. Sentinel's own prompts come from the plugin, so they never count.
  on('prompt.submit', async ($, e, next) => {
    // The notice that one of Sentinel's own check runs ended is Sentinel's; the model never started that run.
    const task = e.origin.kind === 'task-notification' ? /<task-id>([^<]+)<\/task-id>/.exec(e.text)?.[1] : undefined
    if (task && ownTasks.has(task)) return { drop: 'Sentinel read this check run itself' }
    // An overseer's hand-back: Sentinel already has its answer and passes on what the main conversation needs. The user
    // sees this reason as one dim line, and the model doesn't.
    const from = ['composer', 'bridge', 'sdk'].includes(e.origin.kind) ? undefined : /^<agent-message from="([^"]+)">/.exec(e.text)?.[1]
    const look = from ? (await read($, overseers))[from] : undefined
    if (look) return { drop: `overseer: ${look.word ?? 'answered'}` }
    const res = await next(e)
    if (!('drop' in res) && (e.origin.kind === 'composer' || e.origin.kind === 'bridge')) {
      await userSpoke($, e.text)
      // What the person typed, for a quote to use. A prompt they don't see as typed isn't theirs.
      // ponytail: an AskUserQuestion answer doesn't count as a message yet.
      if (!e.isMeta) await keepSaid($, s => ({ ...s, messages: [...s.messages, { text: e.text, at: now() }].slice(-MAX_SAID) }))
    }
    return res
  })

  on('session.compact', async ($, e, next) => {
    const r = await read($, run)
    const keep = () => `A Sentinel plan is locked ("${r.plan!.title}", active state ${r.active}). Keep that fact. Call ${TOOL} with action "status" to reload the details and decisions.`
    const res = await next(e.agentId !== undefined || !isLive(r) ? e : { ...e, instructions: [e.instructions, keep()].filter(Boolean).join('\n\n') })
    // The summary's own request counts too; the engine doesn't say which model made it.
    if ('usage' in res && res.usage) spent($, { ...res.usage, model: 'compaction' }, undefined, e.agentId)
    return res
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const el = $.ui.resolve(e)
    const vm = summarize(await read($, run), looked)
    const v = await read($, view)
    return renderPane(el, vm, v, {
      pick: next => void update($, view, () => next).then(() => (next === 'system' ? lookAll($) : undefined)),
      browser: () => void openBrowser($),
    })
  })
}

const needsYou = (r: Run) => !!r.draft || (isLive(r) && (!!openTrap(r) || waitingOn(r)))

// When the user last typed a prompt or answered a question, and when the main conversation's last two turns started.
// The user spoke for the turn under way if it was after the one before began: a prompt queued while the model worked
// counts in the turn that takes it up.
let typedAt = 0
// The same moment on the engine's clock, which a test can move: how long ago the user typed.
let typedClock = 0
const clockMs = ($: $) => $.clock.now().catch(() => Date.now())
// The user typed a prompt or answered a question: it answers what waits on them, and holds back the next push.
// A reply that starts by refusing doesn't approve a breaking escalation.
const REFUSES = /^\s*(?:no|nope|nah|don[’']?t|do\s+not|stop|cancel|reject|deny)\b/i
async function userSpoke($: $, text = '') {
  typedAt = Date.now()
  typedClock = await clockMs($)
  const refuses = REFUSES.test(text)
  await change($, r => {
    const h = heard(r, Math.max(Date.now(), (r.escalatedAt ?? 0) + 1), !refuses)
    // A refusal answers the breaking escalation, so a later message can't approve it: Claude escalates again to ask anew.
    return refuses && h.breakingAt !== undefined ? { ...h, breakingAt: undefined } : h
  })
  await after($)
}
// A question reaches a user who typed this recently; one who has been away longer, Claude decides for.
const ASK_MS = 2 * 60_000
const typedLately = async ($: $) => typedAt > 0 && (await clockMs($)) - typedClock < ASK_MS
let turnAt = 0
let lastTurnAt = 0
let turns = 0
const spoke = () => typedAt > 0 && typedAt >= lastTurnAt

// Background work holds a push on, or a member's hand-back, for this long at most: a server or a watcher never ends.
const HOLD_MS = 30 * 60_000
// How many times a member's check runs while its files keep changing under it.
const CHECK_RUNS = 3
// A turn that ends within TALK_MS of the user's prompt most likely answered it: a question, or being told to stop.
// Pushing on then would talk over them; a long stretch of work after their prompt still gets pushed on.
const TALK_MS = 5 * 60_000
// wf: a workflow run, which holds until it ends: its result wakes the conversation.
type Flying = { id: string; what: string; wf?: true }
// The background work in flight at each conversation's latest stop ('' for the main one), and when each was first seen.
const inFlight = new Map<string, { at: number; tasks: Flying[] }>()
// On the engine's clock, which a test can move. named: when a push last named the run, which starts its hold over, so a
// run the conversation stops beside again is named once per HOLD_MS, not at every stop.
const firstSeen = new Map<string, number>()
const named = new Map<string, number>()
function seen(agent: string, at: number, tasks?: { id: string; type?: string; status: string; description: string }[], crons?: { id: string; prompt?: string }[]) {
  const live: Flying[] = [
    ...(tasks ?? []).filter(t => !['idle', 'completed', 'failed', 'killed'].includes(t.status)).map(t => ({ id: t.id, what: t.description.slice(0, 80), ...(t.type === 'workflow' ? { wf: true as const } : {}) })),
    ...(crons ?? []).map(c => ({ id: `cron:${c.id}`, what: 'a scheduled wake-up' })),
  ]
  for (const t of live) if (!firstSeen.has(t.id)) firstSeen.set(t.id, at)
  inFlight.set(agent, { at: Date.now(), tasks: live })
}
// The Stop input of the conversation that just stopped, taken once. undefined when none came: then only the agent list
// counts.
// ponytail: Stop is taken to come before turn.complete, since a Stop hook may keep the turn going; unverified.
function flight(agent: string) {
  const f = inFlight.get(agent)
  inFlight.delete(agent)
  return f && Date.now() - f.at < 60_000 ? f : undefined
}
// What still holds: the work that has run, or gone unnamed, for less than HOLD_MS. heldTill: when the last of it stops holding.
const since = (t: Flying, at: number) => named.get(t.id) ?? firstSeen.get(t.id) ?? at
const holding = (tasks: Flying[], at: number) => tasks.filter(t => t.wf || at - since(t, at) < HOLD_MS)
const heldTill = (tasks: Flying[], at: number) => Math.max(0, Math.max(...tasks.map(t => since(t, at) + HOLD_MS)) - at) + 1000
// A member's background shells and monitors, by task id: its agent.
const bgBy = new Map<string, string>()
// The states whose member's work is being checked and brought back.
const bringing = new Set<string>()

// What the nudge says to a conversation that is not hands-free. A question only the user can answer is an escalation of kind
// blocked: then nothing pushes the conversation on while it waits.
export const PUSH_HOW = 'Unless you need a breaking-change decision (escalate), continue with the next step. If your last reply asked the user something only they can answer, call plan "escalate" with kind "blocked" and a reason instead, then stop.'

// What it says in a state that ends with the user's review, before it asks them: escalate blocked is no way out of it.
const REVIEW_HOW = "This state ends with the user's review. Carry on with its work, and when it is done call advance with your outcome; that asks them."

// Pushes a stopped main conversation on, unless it waits for the user or for work that wakes it. long: background
// work that has run past HOLD_MS, named so the model can tell a server from a stuck run.
async function push($: $, busy: boolean, long: Flying[]) {
  let go = false
  let state = ''
  let n = 0
  let free = false
  let cap = AUTO_CAP
  let review = false
  const talking = spoke() && (await clockMs($)) - typedClock < TALK_MS
  await change($, r => {
    const out = autoContinue(r, now(), busy, talking)
    go = out.go
    state = out.run.active ?? ''
    n = out.run.auto
    free = !!out.run.handsFree
    cap = capOf(out.run)
    review = waitOf(stateOf(out.run)) === 'after' && !pendingOf(out.run)
    return out.run
  })
  if (!go) return
  void after($)
  const t = await clockMs($)
  for (const w of long) named.set(w.id, t)
  const still = long.length ? ` Background work has run for over ${HOLD_MS / 60_000} minutes: ${long.map(t => t.what).join('; ')}. If it is a server or a watcher, carry on with the plan beside it.` : ''
  const how = free ? `${HANDS_FREE} Continue with the next step.` : review ? REVIEW_HOW : PUSH_HOW
  tell($, `${TAG} The plan is locked and not finished (state ${state}). ${how}${still} Auto-continue ${n} of ${cap}.` )
}

// Hands-free on or off. Turned on while the conversation sits waiting, it wakes it.
async function setFree($: $, on: boolean) {
  await change($, x => handsFree(x, on, now()))
  if (on && !turning) later($, FREE)
}
const FREE = `${TAG} ${HANDS_FREE} Continue with the plan.`

// The user's /sentinel finish.
async function finishNow($: $, why: string): Promise<string> {
  const ran = await planCall($, { action: 'finish', ...(why && { reason: why }) }, true)
  if (ran.deny !== undefined) return ran.deny
  const text = String(ran.result)
  // Sentinel's earlier prompts may still wait in the queue and arrive in the same turn as this one.
  later($, `${TAG} The user closed the plan with /sentinel finish. ${text} Any Sentinel message with this one that says to continue is out of date. Leave the plan's states as they are, and tell the user in a line or two where the work stands.`)
  return text
}

// The user's /sentinel skip, or Skip on the dashboard.
async function skipNow($: $, raw: string): Promise<string> {
  const [id = '', ...why] = raw.split(/\s+/)
  if (!isLive(await read($, run))) return 'No plan is running.'
  const ran = await planCall($, { action: 'skip', to: id, reason: why.join(' ') || 'The user skipped it.' }, true)
  if (ran.deny !== undefined) return ran.deny
  $.ui.toast(`Sentinel: ${id} skipped`)
  later($, `${TAG} The user skipped ${id}. Call ${TOOL} with action "status", then continue the work.`)
  return `Skipped ${id}.`
}

async function openPane($: $, focus: boolean) {
  if (focus) await update($, view, () => 'focus' as View)
  await $.ui.open({ id: PANE, title: 'Sentinel' })
}

// Locks the draft with the depth answers ticked: those picked by id, or without a pick the ones ticked now (Claude's
// recommended ones, as the user left them on the page). A state that an unticked answer names comes out first, unless
// a ticked one names it too. /sentinel lock, the band's Lock and the dashboard's all come here.
async function lockNow($: $, picked?: string[], free = false): Promise<string> {
  const r = await read($, run)
  const depth = (r.draft && r.held?.depth) || []
  const ticked = (id: string) => (picked ? picked.some(p => p.toLowerCase() === id.toLowerCase()) : !!depth.find(x => x.id === id)?.on)
  const unknown = (picked ?? []).filter(p => !depth.some(x => x.id.toLowerCase() === p.toLowerCase()))
  if (r.draft && unknown.length) {
    return depth.length ? `${unknown.join(', ')} ${unknown.length > 1 ? 'are' : 'is'} not one of the draft's depth answers: ${depth.map(x => x.id).join(', ')}. Nothing was locked.`
      : 'The draft has no depth answers to tick. Lock it with /sentinel lock alone.'
  }
  // A plan doesn't lock while an MCP server needed here isn't ready, so the work never starts without it. The plan
  // keeps the list as it stands now.
  const mcps = (await needed($)).map(x => x.name)
  const mcp = r.draft ? await mcpGate($, mcps) : undefined
  if (mcp) return `${mcp.why} Connect ${mcp.it} with /mcp, then lock again. Nothing was locked.`
  const chosen = depth.filter(x => ticked(x.id))
  const unanswered = (r.draft?.plan?.states ?? []).filter(s => s.added && !s.okAt).map(s => s.id)
  const looser = r.draft && !free ? looserLeft(r.draft.library, r.draft.plan?.states ?? []) : []
  const stands = looser.length ? `Left at the plan's weight: ${looser.join(', ')}, looser settings Claude asked for that nobody answered.` : ''
  const left = depth.filter(x => !ticked(x.id))
  const gone = [...new Set(left.flatMap(x => (x.state && !chosen.some(c => c.state === x.state) ? [x.state] : [])))]
  if (gone.length) {
    const why = await changeDraft($, held => ({ ...dropStates(held, gone), depth: undefined }), '')
    if (why) return `Sentinel couldn't take out ${gone.join(', ')}: ${why}`
  }
  let d: Run | undefined
  let flows = ''
  await change($, x => {
    if (!x.draft) return x
    flows = workflowLock(x.draft.plan?.states ?? [])
    const locked = lockDraft(x.draft.library ? { ...x, draft: { ...x.draft, library: { ...x.draft.library, mcps } } } : x, now())
    return (d = free ? handsFree(locked, true, now()) : locked)
  })
  if (!d) return 'No draft to lock.'
  void after($)
  const unsaved = d.drawing ? await saveMap($, d.drawing.map) : undefined
  const took = gone.length ? `Sentinel took out ${gone.join(', ')}, there only for answers the user left unticked.` : ''
  const picks = [chosen.length ? `The user chose: ${texts(chosen)}.` : '', left.length ? `The user left out: ${texts(left)}.` : '', took, stands, flows, unsaved ?? ''].filter(Boolean).join(' ')
  later($, `${TAG} The user checked the draft and locked "${d.plan!.title}". Active state: ${d.active}.${picks ? ` ${picks}` : ''}${free ? ` ${HANDS_FREE}` : ''} Call ${TOOL} with action "status" first, then continue the work.`)
  const tickedNow = chosen.map(x => (x.state ? `${x.id} (keeps ${x.state})` : x.id)).join(', ')
  return `Locked "${d.plan!.title}" at ${d.active}.${chosen.length ? ` Ticked ${tickedNow}.` : ''}${gone.length ? ` Took out ${gone.join(', ')}, named by answers you left unticked.` : ''}${unanswered.length ? ` Kept ${unanswered.join(', ')}, which Claude added.` : ''}${stands ? ` ${stands}` : ''}${flows ? ` ${flows}` : ''}${unsaved ? ` ${unsaved}` : ''}`
}

const keepNow = ($: $, id: string) => change($, x => keepAdded(x, id, now()))

// The user's answer on one row of the draft's settings. A string says why it didn't go through.
async function answerRow($: $, id: string, keep: boolean): Promise<string> {
  const d = (await read($, run)).draft
  const row = d && settingRows(d).find(x => x.id === id)
  if (!row) return 'That setting has changed. Check the draft again.'
  if (row.kind === 'weight' && keep) return void (await change($, x => keepWeights(x, row.states))), ''
  if (row.kind === 'plan') {
    const l = await libraryNow($)
    return changeDraft($, held => (held.library ? { ...held, library: planLibrary({ ...answerSetting(held.library, row.key!, keep, l.items), items: l.items, project: l.project, preset: l.preset, personal: l.personal, pick: held.library.preset }) } : held), '')
  }
  return changeDraft($, held => (row.kind === 'weight' ? dropWeights(held, row.states) : dropAdd(held, row.states, row.name!)), '')
}

// Keep or Run it normally on a workflow the draft shows, from the page or the band. key: the draft the user saw, checked
// again inside the change, so a revise that lands meanwhile isn't kept. Keep needs no replay; Run it normally takes it
// out of what Claude sent, so a later replay doesn't bring it back.
async function answerWorkflow($: $, id: string, keep: boolean, key: string | undefined): Promise<string> {
  const stale = 'That workflow has changed. Check the draft again.'
  const r = await read($, run)
  if (draftKey(r) !== key || !r.draft?.plan?.states.find(s => s.id === id)?.workflow) return stale
  if (!keep) return changeDraft($, held => dropWorkflow(held, id), '')
  let why = ''
  await change($, x => (draftKey(x) === key ? keepWorkflow(x, id) : ((why = stale), x)))
  return why
}

// Takes a state Claude added out of the draft. Only those: a state with a quote was asked for, and a flow's is the user's.
async function takeOut($: $, id: string): Promise<string> {
  const st = (await read($, run)).draft?.plan?.states.find(s => s.id === id)
  if (!st?.added) return `${id} is not a state Claude added to the draft.`
  return changeDraft($, held => dropStates(held, [id]), `Took ${id} out of the draft.`)
}
// The answers in one sentence, each without its closing full stop.
const texts = (xs: Depth[]) => xs.map(x => x.text.replace(/\.+$/, '')).join('; ')

async function pause($: $): Promise<string> {
  const r = await read($, run)
  if (!isLive(r)) return r.paused ? 'Sentinel is already paused.' : 'No plan is running.'
  await change($, x => ({ ...x, paused: true, log: [...x.log, { t: now(), icon: '‖', tone: 'warn' as const, text: 'Paused' }] }))
  await after($, true)
  const members = Object.keys(r.running ?? {})
  const end = members.length ? ` Member agents end with the session: ${members.join(', ')} can be briefed again, and ${members.length > 1 ? 'their worktrees stay' : 'its worktree stays'}.` : ''
  return `Paused at ${r.active}. Edits, questions and stopped turns go unchecked until /sentinel resume. It's safe to close this session: the plan is saved, and /sentinel resume picks it up in a later one.${end}`
}

// Resumes a paused plan, or the unfinished plan an earlier session left in .sentinel/run.json.
async function resume($: $): Promise<string> {
  const cur = await read($, run)
  if (isLive(cur)) return 'The plan is already running.'
  const old = isUnfinished(cur) ? undefined : await saved($)
  const k = isUnfinished(cur) || old || keptDraft(cur) ? undefined : await savedDraft($)
  if (k) {
    await change($, x => ({ ...x, ...freshCount(x, new Date().toISOString()), ...k }))
    lastDraft = 'brought back'
    void $.ui.open({ id: PANE, title: 'Sentinel' })
    const what = k.draft ? `the draft "${k.draft.plan?.title}"` : k.held ? `the plan Claude sent, "${k.held.title}",` : 'your sign-off'
    later($, `${TAG} The user brought back ${what.replace('your', 'their')} from an earlier session. Files may have changed since, so call ${TOOL} with action "status" first. A draft that starts partway needs sending again, as its earlier checks ran before the restart.`)
    return `Brought back ${what} from an earlier session. ${k.draft ? 'Lock it with /sentinel lock.' : k.held ? 'Sign it off with /sentinel lock.' : 'Claude can send the plan now.'}`
  }
  if (!isUnfinished(cur) && !old) return 'Nothing to resume: no unfinished plan or draft in this session or in .sentinel.'
  // The plan on disk takes over. A draft of this session stays on disk for afterwards.
  if (old) lastDraft = undefined
  const from = old ? ' from an earlier session' : ''
  // What this session spent before the resume didn't go on this plan.
  const cost = old ? await $.session.usage().then(u => u.cost?.usd, () => undefined) : undefined
  let r = cur
  await change($, x => {
    // A run left by a session that closed stopped working when it was last saved. The gap since then is not task time.
    const { savedAt, ...rest } = old ?? x
    // Member agents end with the session that started them: their states are ready again, and their worktrees stay.
    const kept = old ? Object.keys(rest.running ?? {}).reduce((y, id) => memberOff(y, id, 'its session ended', now(), savedAt ?? Date.now()), rest) : rest
    const b = old && savedAt ? stopClock(kept, savedAt) : kept
    // Files may have changed while Sentinel wasn't watching, so no earlier check run stands in for a new one.
    r = touched({ ...b, ...(b.usage && cost !== undefined ? { usage: { ...b.usage, last: cost } } : {}), paused: false, auto: 0, log: [...b.log, { t: now(), icon: '▶', tone: 'ok' as const, text: `Resumed${from}` }] })
    return r
  })
  void $.ui.open({ id: PANE, title: 'Sentinel' })
  later($, `${TAG} The user resumed the plan "${r.plan!.title}"${from} at state ${r.active}. Files may have changed while Sentinel wasn't watching, so call ${TOOL} with action "status" first. Work done in the meantime counts: if ${r.active} is done, advance.`)
  return `Resumed "${r.plan!.title}" at ${r.active}.`
}

// The one way Sentinel tells Claude something: a prompt it reads next. Never throws.
const tell = ($: $, text: string) => void $.prompt.submit({ text }).catch(() => undefined)
// A command holds the turn while it runs, so its prompt for the model goes once it has returned.
const later = ($: $, text: string) => void $.clock.after(0, () => tell($, text))

// The session's agents; a failed list counts as none.
const agents = ($: $) => $.agent.list().catch(() => [])
const working = (a: { status: string }) => a.status === 'pending' || a.status === 'running' || a.status === 'waiting'
// Agents still at work, leaving out an overseer: it holds off neither Auto-continue nor the clock.
const agentsAtWork = async ($: $) => {
  const looks = await read($, overseers)
  return (await agents($)).some(a => working(a) && !looks[a.id])
}

// The minute tick. A state past a mark goes on record first, so a slow git can't start a second agent, and a mark passed
// while an agent still looks is on record with no new agent.
// ponytail: the active state only, so a member's state gets no overseer. Walk r.running too if a member drags on.
async function overseerLook($: $) {
  const due = timeDue(await read($, run), await clockMs($))
  if (!due) return
  await change($, r => timeMarked(r, due, now()))
  if ((await startLook($, due)) === 'refused') {
    const r = await read($, run)
    nudge($, timeNote(r, due), holdsNudge(r))
  }
}

// Starts an overseer on a time mark or a stuck mark: started, refused by the engine, or none (the switch is off, or one
// is still looking). Switched off in the Library, no agent starts; a plan locked before the switch existed has no
// overseer either, and the next plan does.
async function startLook($: $, why: TimeMark | Trap): Promise<'started' | 'refused' | undefined> {
  const locked = (await read($, run)).library
  if (locked && !locked.on.includes('overseer')) return undefined
  const looks = await read($, overseers)
  const list = await agents($)
  if (list.some(a => working(a) && looks[a.id])) return undefined
  const diff = await uncommitted($, (await read($, run)).plan?.states ?? [])
  const r = await read($, run)
  const others = list.filter(working).map(a => a.description ?? a.id)
  const description = `overseer ${why.state}`
  const spawned = await $.agent.spawn({ prompt: overseerPrompt(r, why, diff, others), description, subagentType: 'Explore', model: 'opus' })
    .catch((err: unknown) => ({ deny: err instanceof Error ? err.message : String(err), agentId: undefined }))
  if (spawned.deny !== undefined) return 'refused'
  // Core sets agentId. A spawn a hook answered carries none, and the list still finds the agent.
  const id = spawned.agentId ?? (await agents($)).findLast(a => a.description === description)?.id
  if (id) await update($, overseers, m => ({ ...m, [id]: { state: why.state, ...('pattern' in why ? { trap: why.step } : {}) } }))
  return 'started'
}

// An overseer answered. It all goes in the log and the run's looks, as FINE on a time mark goes nowhere else. FINE on a
// stuck mark lifts it for the visit, and Claude hears so. The main conversation hears the rest, unless the state has
// since finished or the stuck mark has ended.
async function overseerAnswered($: $, id: string, answer: string) {
  const { state, trap } = (await read($, overseers))[id]!
  const said = overseerSays(answer)
  // A stuck look asks only whether it is stuck, so a FASTER said anyway means it is.
  const word = trap !== undefined && said.word === 'faster' ? 'wrong' : said.word
  const rest = said.rest
  await update($, overseers, m => ({ ...m, [id]: { state, word, ...(trap !== undefined ? { trap } : {}) } }))
  // The log keeps a short line; the look keeps the whole answer, which the overseer is told to keep to five lines.
  const whole = rest.replace(/\s+/g, ' ').trim().slice(0, 1500)
  const line = whole.slice(0, 140)
  const at = Date.now()
  await change($, r => {
    const lift = word === 'fine' && trap !== undefined ? r.traps.find(x => x.step === trap && x.end === undefined) : undefined
    return {
      ...r,
      looks: [...(r.looks ?? []), { state, why: trap === undefined ? 'time' as const : 'stuck' as const, ...(trap !== undefined ? { trap } : {}), at, word, ...(whole ? { line: whole } : {}) }].slice(-100),
      traps: lift ? r.traps.map(x => (x === lift ? { ...x, end: r.step, muted: true as const, mutedUntil: r.step + 2 * K } : x)) : r.traps,
      log: [...r.log, { t: now(), icon: '!', tone: word === 'fine' || word === 'silent' ? 'dim' : 'warn', text: `${state} · overseer: ${word}${line ? ` · ${line}` : ''}` },
        ...(lift ? [{ t: now(), icon: '✓', tone: 'ok' as const, text: 'Released · the overseer says it is moving' }] : [])],
    }
  })
  const r = await read($, run)
  if (word === 'silent' || !isLive(r) || r.active !== state) return
  const mark = trap === undefined ? undefined : r.traps.find(x => x.step === trap)
  if (mark?.muted) return nudge($, `${TAG} Sentinel's overseer looked at the stuck mark on ${state} and says the work is moving${rest ? `:\n${rest}` : '.'}\nThe stuck mark is lifted; Sentinel will watch again if it stays stuck. Go on.`, holdsNudge(r))
  if (word === 'fine' || mark?.end !== undefined) return
  $.ui.toast(`Sentinel: the overseer found something on ${state}`)
  if (mark) return nudge($, `${TAG} Sentinel's overseer, a read-only agent, looked at the stuck mark on ${state} and ${word === 'unclear' ? 'says' : 'says it is stuck'}:\n${rest}\nThis does not stop the run. Try what it says. Record what you found with "decide" and the topic "stuck on ${state}", and go on.`, holdsNudge(r))
  nudge($, `${TAG} Sentinel's overseer, a read-only agent that looks in when a state runs long, says about ${state}: ${word === 'unclear' ? '' : `${word.toUpperCase()}\n`}${rest}\nThis does not stop the run. If it holds, act on it. Record what you found with "decide" and the topic "time on ${state}", and go on.`, holdsNudge(r))
}

const runFile = async ($: $) => `${await $.session.root()}/.sentinel/run.json`
const draftFile = async ($: $) => `${await $.session.root()}/.sentinel/draft.json`
// What a draft or a sign-off needs back after a restart. It goes apart from run.json, so it never replaces an earlier
// session's plan. Typed messages stay out, as in run.json.
type Kept = Pick<Run, 'draft' | 'held' | 'signedOff' | 'review' | 'sources'>
const keptDraft = (r: Run): Kept | undefined => (!isUnfinished(r) && (r.draft || r.held || (r.signedOff && !r.plan)) ? { draft: r.draft, held: r.held, signedOff: r.signedOff, review: r.review, sources: r.sources } : undefined)
const savedDraft = async ($: $): Promise<Kept | undefined> =>
  keptDraft({ ...emptyRun(), ...(await $.fs.read(await draftFile($)).then(t => JSON.parse(String(t)) as Partial<Run>).catch(() => undefined)) })

// Parallel states are an experimental switch, off by default. It is saved per project, apart from the plan, so a reset
// or a new plan keeps it. Only /sentinel parallel writes it.
const PARALLEL_FILE = '.sentinel/parallel'
// The last value read, for the browser page's snapshot, which is written after every call. A new session reads it once.
let parallelSeen: boolean | undefined
const parallelOn = async ($: $): Promise<boolean> =>
  (parallelSeen = String(await $.fs.read(`${await $.session.root()}/${PARALLEL_FILE}`).catch(() => '')).trim() === 'on')

async function setParallel($: $, want: string): Promise<string> {
  if (!want) {
    return (await parallelOn($))
      ? 'Parallel states are on (experimental). Turn them off with /sentinel parallel off.'
      : 'Parallel states are off. Turn them on with /sentinel parallel on (experimental).'
  }
  if (want !== 'on' && want !== 'off') return 'Use /sentinel parallel on or /sentinel parallel off.'
  const dir = `${await $.session.root()}/.sentinel`
  await $.fs.write(`${dir}/.gitignore`, IGNORE)
  await $.fs.write(`${dir}/parallel`, want)
  // The browser page draws parallel runs differently, so it gets a fresh snapshot.
  parallelSeen = want === 'on'
  void after($)
  if (want === 'off') return 'Parallel states are off. From now on states run one at a time in the listed order. States already started carry on as they are.'
  const r = await read($, run)
  const states = (r.draft ?? r).plan?.states
  const apart = states && (r.draft || isLive(r)) ? [untestedNote(states), r.draft ? lineNote(states) : undefined].flatMap(n => n?.replace('[sentinel] ', '\n') ?? []).join('') : undefined
  return `Parallel states are on (experimental). From now on each state starts as soon as the states it needs are done. States already started carry on as they are.${apart ?? ''}`
}

async function saved($: $): Promise<Run | undefined> {
  const r = await $.fs.read(await runFile($)).then(t => JSON.parse(String(t)) as Run).catch(() => undefined)
  return r && isUnfinished(r) ? r : undefined
}

// user: the user asked for this call themselves (/sentinel skip, Skip on the dashboard). signal: aborts when the user
// stops the model's call, which then changes nothing.
// agreed: the user already said yes to the parts this call drops, from the band's Answer button.
// pick: the preset Claude picked with this define, which the project already points at (pickPreset).
async function planCall($: $, raw: PlanInput, user = false, signal?: AbortSignal, agreed = false, pick?: PresetPick): Promise<Result> {
  const typed = user || spoke()
  // What a plan is locked with comes from the switches files, never from the model.
  const { library: _library, named: _named, messages: _messages, drawn: _drawn, approved: _approved, ...sent } = raw
  let input = relInput(await $.session.root(), { ...sent, ...(sent.states ? { states: sent.states.map(({ weightOk: _ok, flow: _flow, ...s }) => s) } : {}) })
  // A skip may name a built-in by its title, as the Library page shows it.
  if (input.action === 'decide' && input.skip) input = { ...input, skip: input.skip.split(',').map(n => BUILTINS.find(b => b.title.toLowerCase() === n.trim().toLowerCase())?.name ?? n.trim()).join(', ') }
  const label = `plan ${input.action}${input.to ? ` → ${input.to}` : ''}`
  if (input.action === 'brief') return brief($, input, label)
  if (input.action === 'flow') return draftFlow($, input, label)
  if (input.action === 'library') return libraryAction($, input, label)
  // A plan an earlier session left in .sentinel/run.json: finish closes it in the turn the user asks, with no resume
  // first, and status and the "No plan is locked" refusals say it's there.
  const left = isUnfinished(await read($, run)) ? undefined : await saved($)
  const closing = !!left && input.action === 'finish' && typed
  if (closing) {
    const { savedAt, ...rest } = left!
    await change($, () => (savedAt ? stopClock(rest, savedAt) : rest))
  }
  const leftNote = left && !closing ? `An unfinished plan "${left.plan!.title}" from an earlier session is saved in .sentinel. The user brings it back with /sentinel resume, or asks you to close it with finish.` : undefined
  // advance runs the check itself, unless the state's last call is a passing run of it that still holds. Plan calls
  // in between change no files.
  const was = await read($, run)
  // A preset Claude picks goes with a define. One sent before the user signs off is held as sent, and picks at the sign-off.
  if (input.preset !== undefined && input.action === 'revise') return record($, { deny: 'A preset is picked with define: send define again with it.' }, { kind: 'plan', label, denied: true })
  if (input.preset !== undefined && input.action === 'define' && was.signedOff && !pick) return pickPreset($, raw, input, label, user, signal, agreed)
  // A redraw the user asked for, with no plan running: the old drawing stays until they say yes in the dialog.
  if (input.action === 'map' && input.redraw !== undefined && !isUnfinished(was)) {
    return was.draft
      ? record($, { deny: 'A draft is open, so put the redrawn parts in its "system" with revise. The map file changes when the plan locks.' }, { kind: 'plan', label, denied: true })
      : redrawMap($, input, label)
  }
  // A new plan, or a new draft, takes the Library as the switches set it now. A revise keeps the draft's copy. The
  // flows that are on add themselves by their rules.
  const lib = input.action === 'define' ? await libraryNow($).catch(() => undefined) : undefined
  if (lib) input = { ...input, library: planLibrary(lib) }
  const ruled = lib && was.signedOff ? withRules(input, lib.flows.filter(f => lib.on.includes(f.name))) : undefined
  if (ruled) input = ruled.input
  // The experimental switch, as this plan has it. Off, what Claude sent for it goes. On, Sentinel checks it. A define from
  // before the sign-off keeps it as sent: it comes back through here at the sign-off, when there is what the user typed.
  let dropped: string | undefined
  if (input.action === 'define' || input.action === 'revise') {
    const midRun = input.action === 'revise' && addsMidRun(was)
    const base = input.action === 'define' ? input.library : (midRun ? was : was.draft)?.library
    if (!base?.states) {
      const off = withoutSettings(input)
      input = off.input
      dropped = off.had ? SETTINGS_OFF : undefined
    } else if (was.signedOff || midRun) {
      const typedNow = (await saidNow($)).messages.map(m => m.text)
      const sentStates = settledStates(input, base, typedNow)
      if (typeof sentStates === 'string') return record($, { deny: sentStates }, { kind: 'plan', label, denied: true })
      input = sentStates
      if (input.settings !== undefined && !midRun) {
        const l = lib ?? await libraryNow($)
        const got = planSettings(base, input.settings, l.items, typedNow)
        if (typeof got === 'string') return record($, { deny: got }, { kind: 'plan', label, denied: true })
        const { settings: _settings, ...rest } = input
        input = { ...rest, library: planLibrary({ ...got, items: l.items, project: l.project, preset: l.preset, personal: l.personal, pick: base.preset }) }
      }
    }
    // The workflows switch, the same way, read from the draft's copy of the Library, or the run's when no draft is open.
    const wfLib = input.action === 'define' ? input.library : (was.draft ?? was).library
    if (!wfLib?.on.includes(WORKFLOWS)) {
      const off = withoutWorkflows(input)
      input = off.input
      if (off.had) dropped = [dropped, WORKFLOWS_OFF].filter(Boolean).join('\n')
    }
  }
  // The preset Claude picked, on record: the plan's decisions list it, and the draft card shows it.
  if (pick && input.library) {
    const reason = pick.quote ? `the user asked: "${pick.quote}"` : pick.why
    input = { ...input, library: { ...input.library, preset: pick }, decisions: [...(input.decisions ?? []), { topic: 'Preset', choice: pick.was ? `${pick.name}, in place of ${pick.was}` : pick.name, ...(reason ? { reason } : {}) }] }
  }
  const check = input.action === 'advance' ? forwardCheck(was, input.to) : undefined
  let note: string | undefined
  let slow: string | undefined
  let passing = !!check
  if (check && !knownPass(was, visitOf(was).findLast(c => c.kind !== 'plan'), check)) {
    const ran = await runCheck($, check, { signal })
    if ('deny' in ran) return record($, { deny: `Sentinel couldn't run \`${check}\`: ${ran.deny}` }, { kind: 'plan', label, denied: true })
    if (signal?.aborted) return { deny: STOPPED }
    if (ran.stuck) return record($, { deny: stuckText(check, ran) }, { kind: 'plan', label, denied: true })
    note = await track($, { kind: 'check', label: check, pass: ran.pass, ...failSig(ran.text), tail: tailOf(ran.text), touches: was.touches ?? 0, ms: ran.took })
    slow = slowNote(was, check, ran.took)
    passing = ran.pass
  }
  // fails-without-change: a passing check runs again in a copy of the project without the visit's code changes.
  const wo = passing ? rerunOf(was) : undefined
  const without: Without | undefined = typeof wo === 'string' ? { skipped: wo } : wo && (await rerun($, check!, was.active!, wo, signal))
  if (signal?.aborted) return { deny: STOPPED }
  // A plan picked up partway: the checks of the states it starts after have to pass now.
  const proofs: Proofs = {}
  // Done states fixed in this state: their checks run again before it moves on.
  if (input.action === 'advance') {
    for (const c of fixChecks(was, input.to)) {
      const ran = await runCheck($, c)
      if ('deny' in ran) return record($, { deny: `Sentinel couldn't run \`${c}\`: ${ran.deny}` }, { kind: 'plan', label, denied: true })
      if (ran.stuck) return record($, { deny: stuckText(c, ran) }, { kind: 'plan', label, denied: true })
      proofs[c] = { pass: ran.pass, sigText: failSig(ran.text).sigText, tail: lastLines(ran.text) }
    }
  }
  // An advance (or a skip) that would complete the plan first runs the final checks. One cut short leaves the plan as
  // it is: nothing completes and nothing reopens.
  let late: string[] = []
  if (input.action === 'advance' || input.action === 'skip') {
    const now0 = await read($, run)
    if (act(now0, input, now(), {}, Date.now(), typed, without).event === 'complete') {
      const out = await finalChecks($, sweepChecks(now0, check).filter(c => !proofs[c]), proofs, signal)
      if (out.cut && !signal?.aborted) {
        const fails = Object.entries(proofs).filter(([, p]) => !p.pass).map(([c, p], k) => withTail(`\`${c}\`: ${p.sigText}`, p, k))
        const deny = `The final checks stopped: \`${out.cut}\` ${out.stuck ? `was stopped as stuck: ${out.stuck}.` : out.lost ? 'left no exit code that Sentinel could read.' : 'was cut short before it finished.'} Nothing changed: ${now0.active} stays active and no state reopened.${fails.length ? `\nFailing so far:\n${fails.join('\n')}` : ''}\nAdvance again to finish them. The passes so far hold while nothing changes.`
        return record($, { deny }, { kind: 'plan', label, denied: true })
      }
      late = out.late
    }
  }
  const whole = input.action === 'define' ? input : input.action === 'revise' ? revised(was, input) : undefined
  if (typeof whole === 'object' && was.signedOff) {
    for (const c of priorChecks(whole)) {
      const ran = await runCheck($, c)
      if ('deny' in ran) return { deny: `Sentinel couldn't run \`${c}\`: ${ran.deny}` }
      if (ran.stuck) return { deny: stuckText(c, ran) }
      proofs[c] = { pass: ran.pass, sigText: failSig(ran.text).sigText, tail: lastLines(ran.text) }
    }
    const named = await namedFile($, keptSources(was), whole.source)
    if (named) input = { ...input, named }
    input = { ...input, messages: (await saidNow($)).messages }
  }
  if (input.action === 'revise' && addsMidRun(was)) input = { ...input, messages: (await saidNow($)).messages }
  if (signal?.aborted) return { deny: STOPPED }
  // The drawing joins the map the plan is built on, and what Sentinel finds of it goes with the input.
  let guessed: string[] = []
  if (input.action === 'map' || input.action === 'revise' || (input.action === 'define' && was.signedOff)) {
    const d = await drawn($, was, input)
    if (typeof d === 'string') return record($, { deny: d }, { kind: 'plan', label, denied: true })
    ;({ input, guessed } = d)
  }
  // A part the user signed off on comes off the map only if they say yes in the dialog. Anything but a yes leaves it there.
  if (input.action === 'map' && (agreed || !was.handsFree)) {
    const ids = signedDrops(was, input)
    if (ids.length) {
      const sent = input
      const answer: Answer = agreed ? { how: 'yes' } : await askHeld($, dropAsk(was, ids, input.reason ?? ''), {
        still: async () => {
          const r = await read($, run)
          return signedDrops(r, sent).length > 0
        },
        settle: async a => {
          if (a.how !== 'yes') return dropText(ids, a)
          const out = await planCall($, raw, user, undefined, true)
          return `The user said yes after all. ${String(out.deny ?? out.result)}`
        },
      })
      if (answer.how !== 'yes') return record($, { deny: dropText(ids, answer) }, { kind: 'plan', label, denied: true })
      input = { ...input, approved: ids }
    }
  }
  // A define that would lock the plan now (the user approved it in plan mode) waits for the MCP servers it needs.
  if (input.action === 'define' && act(was, input, now(), proofs, Date.now(), typed, without).event === 'locked') {
    const mcp = await mcpGate($, input.library?.mcps)
    if (mcp) return record($, { deny: `The plan can't lock: ${mcp.why} Ask the user to connect ${mcp.it} with /mcp, then send define again. Nothing was locked.` }, { kind: 'plan', label, denied: true })
  }
  let acted: Acted | undefined
  let fresh = false
  await change($, r => {
    let x = act(r, input, now(), proofs, Date.now(), typed, without)
    fresh = !!x.run.pending && x.run.pending !== r.pending
    // A stop that waits on the user is theirs to open in the dialog, and a typed message does not open it.
    if (x.stop && x.run.pending) x = { ...x, run: { ...x.run, pending: { ...x.run.pending, ok: x.run.pending.ok ?? false } } }
    acted = x
    return x.run
  })
  const a = acted!
  const p = a.run.pending
  if (fresh && p) $.ui.toast(p.kind === 'before' ? `Sentinel: ${p.state} asks for your OK before it starts` : `Sentinel: ${p.state} is ready for your review`)
  if (a.stop && p) {
    const ask = stopAsk(a.run, a.stop)
    if (ask) {
      const answer = await askIn($, ask)
      const told = stopText(p, answer)
      await change($, r => stopSettled(r, answer, now(), Date.now()))
      if (answer.how === 'yes' && a.stop === 'after') {
        // The work is accepted: the advance goes through now, in this call.
        const again = await planCall($, raw, user, signal)
        return again.deny !== undefined ? again : ({ ...again, result: `${told} ${String(again.result)}` } as Result)
      }
      const sorry = a.stop === 'after'
      return attach(attach(await record($, sorry ? { deny: told } : { result: told }, { kind: 'plan', label, denied: sorry }), note), slow)
    }
  }
  // The checks that passed in this call prove their states' parts: the state just left, and the done states whose checks ran again.
  if (a.ok && input.action === 'advance') {
    const again = (a.run.plan?.states ?? []).filter(s => s.check && proofs[s.check]?.pass).map(s => s.id)
    const left = forwardState(was, input.to)
    await markPass($, [...(left ? [left] : []), ...again])
  }
  // The map is saved once the plan locks, and when the map changes in a plan that runs: a draft leaves the file alone.
  const mapSaved = a.ok && (a.event === 'locked' || input.action === 'map') && a.run.drawing ? await saveMap($, a.run.drawing.map) : undefined
  const drawnNotes = [guessed.length ? `Sentinel could not find ${guessed.join(', ')} where you cited it, so ${guessed.length === 1 ? 'that outside part is' : 'those outside parts are'} marked as a guess. The user can confirm or remove ${guessed.length === 1 ? 'it' : 'them'}.` : '', mapSaved ?? ''].filter(Boolean).join('\n')
  const warn = await atStart($)
  // A plan that names a part whose files changed since the map was drawn: Claude rereads it before relying on the drawing.
  const drifted = a.ok && (input.action === 'define' || input.action === 'revise') ? await driftNote($, a.run) : undefined
  // With parallel states on, the main conversation hears which states can run beside its own.
  const parallel = a.ok && ['define', 'revise', 'advance', 'status'].includes(input.action) && (await parallelOn($))
  const beside = parallel && input.action !== 'revise' ? besideNote(a.run) : undefined
  // A new plan or draft whose parallel states nothing tests together gets a warning, while it can still change.
  const plan = (a.run.draft ?? a.run).plan
  const apart = parallel && (input.action === 'define' || input.action === 'revise') && plan ? untestedNote(plan.states) : undefined
  // At a folder that holds repositories but isn't one, the states that can't get a member, while the plan can still change.
  const alone = parallel && (input.action === 'define' || input.action === 'revise') && plan ? await memberless($, plan.states, (a.run.draft ?? a.run).active) : undefined
  // Only a draft can still change its order.
  const inLine = parallel && (input.action === 'define' || input.action === 'revise') && a.run.draft ? lineNote(a.run.draft.plan!.states) : undefined
  if (input.action === 'status') {
    const map = await mapReply($, a.run, input.area)
    return attach(attach({ result: `${a.text}${leftNote ? `\n${leftNote}` : ''}\nParallel states are ${parallel ? 'on.' : 'off. Only the user turns them on, with /sentinel parallel on.'}${map ? `\n${map}` : ''}` }, warn), beside)
  }
  if (a.event === 'locked') {
    void $.ui.open({ id: PANE, title: 'Sentinel' })
    $.ui.toast(`Sentinel: plan locked, ${stateOf(a.run)?.id} is active`)
  }
  if (a.event === 'drafted') {
    void $.ui.open({ id: PANE, title: 'Sentinel' })
    $.ui.toast('Sentinel: draft ready. Review it from the band above the prompt')
  }
  if (a.event === 'complete') {
    $.ui.toast(`Sentinel: plan ${a.run.closed ? 'closed' : 'complete'}`)
    await logPlan($, a.run)
  }
  const unrun = a.event === 'complete' && late.length
    ? `Not checked again before the plan completed, still running after ${WAIT_MS / 60_000} minutes, so Sentinel stopped it: ${late.map(c => `\`${c}\``).join(', ')}. Tell the user.`
    : undefined
  const rules = a.ok && ruled?.added.length
    ? `Sentinel added the user's flows by their rules: ${ruled.added.join(', ')}. Their states are part of the plan.${ruled.many.length ? ` Rules that matched many states: ${ruled.many.join(', ')}. Tell the user.` : ''}`
    : undefined
  const offered = a.event === 'drafted' && flowsSeen?.length
    ? `Flows the user can add while checking the draft: ${flowsSeen.map(f => (f.description ? `${f.name} (${f.description})` : f.name)).join('; ')}. If one fits this plan, suggest it and where in your reply; the user adds it.`
    : undefined
  return attach(attach(attach(attach(attach(attach(attach(attach(attach(attach(attach(attach(attach(await record($, a.ok ? { result: drawnNotes ? `${a.text}\n${drawnNotes}` : a.text } : { deny: a.text }, { kind: 'plan', label, denied: !a.ok }), note), slow), warn), drifted), beside), apart), alone), inLine), unrun), rules), offered), a.ok ? dropped : undefined), !a.ok && a.text.startsWith('No plan is locked') ? leftNote : undefined)
}

// ---- the drawing: what the model draws with a plan, merged into the project's map ----

// An outside part cited in a file is read from the project only: a path that leaves it reads as not found.
const readInside = ($: $, root: string, file: string): Promise<string | undefined> =>
  /^([a-z]:)?[\\/]/i.test(file) || file.split(/[\\/]/).includes('..') ? Promise.resolve(undefined)
    : Promise.resolve($.fs.read(`${root}/${file}`)).then(t => String(t).slice(0, 2_000_000), () => undefined)

// How many parts get a look at whether their files are there; past it they count as there, so a big map costs a bounded
// number of git runs.
const EXISTS_CAP = 40

// The input with the drawing merged into the map the plan stands on: the project's file for a new plan, the draft's map for
// a revise, the plan's own map while it runs. The model's own "system" is dropped either way. A string says why it can't be.
// Parts drawn now get the commit they were drawn at; outside parts cited in a file are checked, and the ones that fail
// come back as guessed.
async function drawn($: $, was: Run, input: PlanInput, outside = false): Promise<{ input: PlanInput; guessed: string[] } | string> {
  const { system, ...rest } = input
  if (input.action === 'revise' && !was.draft) {
    return system !== undefined && addsMidRun(was) ? 'While a plan runs, change the map with the map action. revise only adds states.' : { input: rest, guessed: [] }
  }
  const root = await $.session.root()
  // outside: a redraw with no plan running, which starts from the project's map, not from a finished plan's.
  const base = (input.action === 'revise' ? was.draft?.drawing?.map : input.action === 'map' && !outside ? was.drawing?.map : undefined) ?? (await mapNow($))
  const inRoot: Git = (args, stdin) => git($, root, args, stdin === undefined ? {} : { stdin })
  // A redraw covers the parts and areas it names: each, and what is inside it, is drawn at the commit now.
  const redone = input.redraw === undefined ? undefined : redrawIds(base, input.redraw)
  if (typeof redone === 'string') return redone
  const head = system !== undefined || redone ? await inRoot(['rev-parse', '--short', 'HEAD']).then(s => s.trim(), () => '') : ''
  let map = base
  let guessed: string[] = []
  if (system !== undefined) {
    const merged = mergeDrawing(base, system)
    if (!merged.ok) return `The drawing was refused: ${merged.error}`
    const before = new Map((base?.parts ?? []).map(p => [p.id, JSON.stringify(p)]))
    const parts = await Promise.all(merged.map.parts.map(async p => {
      if (JSON.stringify(p) === before.get(p.id)) return p
      const checked = await verifyEvidence(p, f => readInside($, root, f))
      return !checked.drawnAt && head ? { ...checked, drawnAt: head } : checked
    }))
    guessed = parts.filter((p, k) => p.evidence !== merged.map.parts[k]!.evidence).map(p => p.id)
    map = { ...merged.map, parts }
  }
  if (map && redone && head) {
    const area = new Set(redone.flatMap(id => partsInside(map!, id)))
    map = { ...map, parts: map.parts.map(p => (area.has(p.id) ? { ...p, drawnAt: head } : p)) }
  }
  if (!map) return { input: rest, guessed: [] }
  const states = input.action === 'define' ? input.states : input.action === 'revise' ? (revised(was, input) as PlanInput).states : was.plan?.states
  const built = new Set((states ?? []).flatMap(s => (Array.isArray(s.parts) ? s.parts : [])))
  const groups = new Set(map.parts.flatMap(p => (p.parent ? [p.parent] : [])))
  // Before a state has started, any files a part has were there before the plan, even if a state will change them: the
  // part reads Will change, and Already there if the state leaves it alone. Later, files of a built part may be the plan's.
  const fresh = input.action === 'define' || (input.action === 'revise' && !!was.draft)
  const look = map.parts.filter(p => p.files?.length && !groups.has(p.id) && (fresh || !built.has(p.id)))
  const capped = look.slice(0, EXISTS_CAP)
  const prints = capped.length
    ? await fingerprintMany(capped.map(p => ({ id: p.id, globs: p.files })), inRoot, globMatch).catch(() => ({} as Record<string, Fingerprint>))
    : ({} as Record<string, Fingerprint>)
  const found = capped.map(p => {
    const fp = prints[p.id]
    return fp && 'files' in fp && fp.files > 0 ? p.id : undefined
  })
  const exists = [...found.filter((id): id is string => !!id), ...look.slice(EXISTS_CAP).map(p => p.id)]
  return { input: { ...rest, drawn: { map, exists } }, guessed }
}

// The parts or areas a redraw names, checked against the map they are on. A string says what is wrong.
function redrawIds(map: SystemMap | undefined, raw: unknown): string[] | string {
  const ids = Array.isArray(raw) ? raw.map(x => (typeof x === 'string' ? x.trim() : '')) : []
  if (!ids.length || ids.includes('')) return 'redraw needs the ids of the parts or areas you reread, as a list of strings.'
  if (!map) return 'There is no map to redraw. Send "system" with the parts to draw.'
  const unknown = ids.filter(id => !map.parts.some(p => p.id === id))
  return unknown.length ? `${unknown.map(id => `"${id}"`).join(', ')} ${unknown.length === 1 ? 'is' : 'are'} not ${unknown.length === 1 ? 'a part' : 'parts'} of the map.` : [...new Set(ids)]
}

// A redraw with no plan running. Claude rereads an area and sends the drawing, and the map file changes only when the user
// says yes: the question names the area and what changed. Any other answer leaves the old drawing.
async function redrawMap($: $, input: PlanInput, label: string): Promise<Result> {
  const refuse = (deny: string) => record($, { deny }, { kind: 'plan', label, denied: true })
  const d = await drawn($, await read($, run), input, true)
  if (typeof d === 'string') return refuse(d)
  const was = (await mapNow($))!
  let map = d.input.drawn!.map
  const drop = [...new Set((input.drop ?? []).map(x => String(x).trim()).filter(Boolean))]
  if (drop.length) {
    const dropped = dropParts(map, drop)
    if (!dropped.ok) return refuse(dropped.error)
    map = dropped.map
  }
  const ids = redrawIds(was, input.redraw) as string[]
  const names = ids.map(id => was.parts.find(p => p.id === id)!.name)
  const changes = changesOf(was, map)
  const same = redrawSame(changes)
  const keep = async (told: string) => {
    const saved = await saveMap($, map)
    await lookAll($)
    return saved ? `${told}\n${saved}` : told
  }
  const answer = await askHeld($, redrawAsk(names, changes), {
    // Saved over a plan or a newer map, a late yes would lose work.
    still: async () => {
      const r = await read($, run)
      return !isUnfinished(r) && !r.draft && JSON.stringify(await mapNow($)) === JSON.stringify(was)
    },
    settle: async a => (a.how === 'yes' ? keep(redrawText(names, a, same)) : redrawText(names, a, same)),
  })
  const told = redrawText(names, answer, same)
  if (answer.how !== 'yes') return refuse(told)
  return record($, { result: await keep(told) }, { kind: 'plan', label, denied: false })
}

// What the model reads of the map in a status reply: the outline, or one area, and the notes the drawing checks left.
async function mapReply($: $, r: Run, area?: string): Promise<string | undefined> {
  const d = (r.draft ?? r).drawing
  const map = d?.map ?? (await mapNow($))
  if (!map) return mapFault ? faultText() : undefined
  const notes = d?.warnings.length ? `\nMap notes:\n${d.warnings.map(w => `- ${w}`).join('\n')}` : ''
  return `${area?.trim() ? areaOf(map, area.trim()) : outlineOf(map)}${notes}`
}

// The project's map file, written the way a merge reads well. Sentinel writes it and never commits it. A string says why
// it could not be saved.
async function saveMap($: $, map: SystemMap): Promise<string | undefined> {
  // A file that is there and does not read is somebody's work, a merge in the middle of being settled: it is not written over.
  await mapNow($)
  if (mapFault) return `Sentinel did not save the map. ${faultText()} The drawing stays in the run only. Tell the user.`
  try {
    await $.fs.write(`${await $.session.root()}/.sentinel/system.json`, formatSystem(map))
    return undefined
  } catch (e) {
    return `Sentinel could not save the map to .sentinel/system.json (${e instanceof Error ? e.message : String(e)}). It stays in the run only. Tell the user.`
  }
}

// What the sign-off adds while quote-the-source is on, so the first define can get it right.
const quoteNote = async ($: $) => ((await libraryNow($).catch(() => undefined))?.on.includes('quote-the-source')
  ? ` Give each state "asked": short quotes copied word for word from the plan the user approved or their typed messages, which Sentinel compares. Where nothing asked for a state, send "added" with your reason instead.`
  : '')

// A copy of the file a plan's `source` names, which can read "docs/plan.md", "docs/plan.md, section 3" or "docs/plan.md
// section 3". None when it names no readable file, when Claude wrote the file, or when `kept` already holds it (the
// approved plan's own file, or a copy taken earlier, so later edits to the file change nothing).
async function namedFile($: $, kept: Source[] | undefined, source: string | undefined): Promise<Source | undefined> {
  const whole = source?.trim()
  if (!whole) return undefined
  const root = await $.session.root()
  const { wrote } = await saidNow($)
  for (const name of new Set([whole, whole.split(',')[0]!.trim(), whole.split(/\s+/)[0]!])) {
    const text = await $.fs.read(/^([a-z]:)?\//i.test(name) ? name : `${root}/${name}`).then(String, () => '')
    if (!text) continue
    const key = pathKey(root, name)
    if (text.length > MAX_COPY || wrote.includes(key) || kept?.some(s => s.name !== undefined && pathKey(root, s.name) === key)) return undefined
    return { kind: 'file', name, text, at: now() }
  }
  return undefined
}

// ---- the library: flows and instructions ----

// Where an item or a switch lives: this project, the preset it uses, or every project (personal). The page and the
// commands say this project, the preset's name, and every project (the word everywhere).
type Scope = 'project' | 'preset' | 'personal'
type Kind = 'flow' | 'instruction'
// A flow as the Library holds it: from a file, or built in (no file, always trusted). weights: a built-in's, which a
// file that takes its place keeps.
type Saved = FlowDef & { scope: LibraryScope; file: string; trusted: boolean; weights?: Weight[] }
type SavedIns = InstructionDef & { scope: Scope; file: string; trusted: boolean }
const isScope = (v: unknown): v is Scope => v === 'project' || v === 'preset' || v === 'personal'
const scopeOf = (word?: string): Scope => (word === 'preset' ? 'preset' : word === 'everywhere' ? 'personal' : 'project')
const DIRS = { flow: 'flows', instruction: 'instructions' } as const
// The preset in use as the Library last read it, when it is on this computer: its files show under its name.
let presetIn: string | undefined
const shown = (scope: Scope, rest: string) => `${scope === 'project' ? '' : '~/'}.sentinel/${scope === 'preset' ? `presets/${presetIn}/` : ''}${rest}`
const shownDir = (scope: Scope, kind: Kind = 'flow') => shown(scope, DIRS[kind])
const NO_HOME = "Sentinel found no home folder (HOME or USERPROFILE), where every project's settings and the presets live."
// The flows and instructions on disk as last read, the files that didn't read as one, what the user asked for in the
// dashboard's "Ask Claude for a flow", and the outcome of the dashboard's last save or delete.
let flowsSeen: Saved[] | undefined
let flowBad: string[] = []
let flowAsk: string | undefined
let flowSaid: { at: number; ok: boolean; text: string } | undefined

// The project's .sentinel folder, the one in the user's home folder, or the preset's this project points at. A preset
// is there when its library.json is; a pointer that isn't a plain name points nowhere, so nothing reads or writes
// outside ~/.sentinel/presets.
async function sentinelDir($: $, scope: Scope, presetOverride?: string | null): Promise<string | undefined> {
  if (scope === 'project') return `${await $.session.root()}/.sentinel`
  const home = (await $.env.get('HOME').catch(() => undefined)) || (await $.env.get('USERPROFILE').catch(() => undefined))
  const dir = home ? `${home.replace(/\\/g, '/').replace(/\/$/, '')}/.sentinel` : undefined
  if (scope === 'personal' || !dir) return dir
  const name = presetOverride === undefined ? (await switches($, 'project')).preset : presetOverride ?? undefined
  const at = `${dir}/presets/${name}`
  return name && presetName(name) === name && (await $.fs.exists(`${at}/library.json`).catch(() => false)) ? at : undefined
}
// Why nothing can be written to a scope with no folder.
async function noDir($: $, scope: Scope): Promise<string> {
  if (scope !== 'preset') return NO_HOME
  const name = (await switches($, 'project')).preset
  return name
    ? `The preset ${name} isn't on this computer, so Sentinel can't change it. Import it, or pick another with /sentinel preset <name>.`
    : 'This project uses no preset, so there is none to change. /sentinel preset <name> picks one.'
}
const itemDir = async ($: $, kind: Kind, scope: Scope, presetOverride?: string | null) => {
  const dir = await sentinelDir($, scope, presetOverride)
  return dir ? `${dir}/${DIRS[kind]}` : undefined
}

// A rule puts checks in plans that nobody looks at first, and an instruction puts words in front of Claude, so only a
// file Sentinel saved on this computer, unchanged since, is on. A file from a clone, a teammate's commit or the model
// still lists, and a flow can still be added by hand, but it stays off until the user saves it here or types
// /sentinel trust. The store keeps each saved file's item, by path.
const TRUSTED = 'trustedFlows'
async function trust($: $, file: string, item?: object): Promise<void> {
  const t = { ...((await $.store.get(TRUSTED).catch(() => undefined)) as Record<string, string> | undefined) }
  if (item) t[file] = JSON.stringify(item)
  else delete t[file]
  await $.store.set(TRUSTED, t)
}
// An item as its file holds it, without what the Library adds.
const defOf = <T extends { scope: unknown; file: string; trusted: boolean }>({ scope: _s, file: _f, trusted: _t, ...def }: T) => def
const nameTaken = (name: string, by: Kind) => `"${name}" is already the name of ${by === 'flow' ? 'a flow' : 'an instruction'}.`

// The flows and instructions on disk: this project's first, then the preset's it uses, then every project's. A file's
// name is its item's name; on a clash within a kind the closest wins. A name serves one item across both kinds: a
// built-in keeps it over a file of the other kind, and a flow over an instruction. A file with a built-in's name of
// its own kind takes the built-in's place and keeps its weights.
async function loadLibrary($: $, presetOverride?: string | null): Promise<{ flows: Saved[]; instructions: SavedIns[] }> {
  const bad: string[] = []
  const t = ((await $.store.get(TRUSTED).catch(() => undefined)) ?? {}) as Record<string, string>
  const targetPreset = presetOverride === undefined ? (await switches($, 'project')).preset : presetOverride ?? undefined
  const hasPreset = !!(await sentinelDir($, 'preset', presetOverride))
  const activePreset = hasPreset ? targetPreset : undefined
  if (presetOverride === undefined) presetIn = activePreset
  const shownFor = (scope: Scope, rest: string) => `${scope === 'project' ? '' : '~/'}.sentinel/${scope === 'preset' ? `presets/${activePreset}/` : ''}${rest}`
  async function files<T extends { name: string }>(kind: Kind, of: (raw: unknown) => T | string) {
    const out: (T & { scope: Scope; file: string; trusted: boolean })[] = []
    for (const scope of ['project', 'preset', 'personal'] as const) {
      const dir = await itemDir($, kind, scope, presetOverride)
      for (const e of dir ? await $.fs.list(dir).catch(() => []) : []) {
        if (e.kind !== 'file' || !e.name.endsWith('.json')) continue
        let f: T | string
        try {
          f = of({ ...JSON.parse(String(await $.fs.read(`${dir}/${e.name}`))), name: e.name.slice(0, -5) })
        } catch (err) {
          f = err instanceof Error ? err.message : String(err)
        }
        if (typeof f === 'string') bad.push(`${shownFor(scope, `${DIRS[kind]}/${e.name}`)}: ${f}`)
        else if (!out.some(x => x.name === f.name)) out.push({ ...f, scope, file: `${dir}/${e.name}`, trusted: t[`${dir}/${e.name}`] === JSON.stringify(f) })
      }
    }
    return out
  }
  const own = (x: { name: string; scope: Scope }, kind: Kind, others: readonly { name: string }[]) =>
    !others.some(o => o.name === x.name) || (bad.push(`${shownFor(x.scope, `${DIRS[kind]}/${x.name}.json`)}: ${nameTaken(x.name, kind === 'flow' ? 'instruction' : 'flow')}`), false)
  const mine = (await files('flow', flowOf)).filter(f => own(f, 'flow', BUILTINS))
  const instructions = (await files('instruction', instructionOf)).filter(x => own(x, 'instruction', [...mine, ...BUILTIN_FLOWS]))
  const flows: Saved[] = [
    ...mine.map(f => {
      const b = BUILTIN_FLOWS.find(x => x.name === f.name)
      return b ? { ...f, weights: b.weights } : f
    }),
    ...BUILTIN_FLOWS.filter(b => !mine.some(f => f.name === b.name)).map(b => ({ ...b, scope: 'built-in' as const, file: '', trusted: true })),
  ]
  if (presetOverride === undefined) {
    flowBad = bad
    flowsSeen = flows
  }
  return { flows, instructions }
}
const loadFlows = async ($: $) => (await loadLibrary($)).flows

// The instructions as the Library lists them: the built-ins, each replaced by a file of its name, then the user's own.
// The user's are told; one that replaces a built-in keeps its weights.
function insItems(user: SavedIns[], presetLabel = presetIn): Omit<LibraryItem, 'on'>[] {
  const pathOf = (x: SavedIns) => `${x.scope === 'project' ? '' : '~/'}.sentinel/${x.scope === 'preset' ? `presets/${presetLabel}/` : ''}instructions/${x.name}.json`
  const mine = ({ file: _file, ...x }: SavedIns, weights?: Weight[]) => ({ ...x, file: pathOf(x as SavedIns), kind: 'told' as const, ...(weights ? { weights } : {}) })
  return [
    ...BUILTINS.map(b => {
      const f = user.find(x => x.name === b.name)
      return f ? mine(f, b.weights) : { ...b, scope: 'built-in' as const, trusted: true }
    }),
    ...user.filter(x => !BUILTINS.some(b => b.name === x.name)).map(x => ({ ...mine(x), own: true })),
  ]
}

// A switches file as saved. A missing or bad one reads as {}, and what in it is neither the weight nor a switch is left out.
async function switches($: $, scope: Scope): Promise<Switches> {
  const dir = await sentinelDir($, scope)
  return dir ? switchesAt($, `${dir}/library.json`) : {}
}
async function switchesAt($: $, file: string): Promise<Switches> {
  try {
    const s = JSON.parse(String(await $.fs.read(file))) as Record<string, unknown>
    const on = s.on && typeof s.on === 'object' && !Array.isArray(s.on) ? Object.fromEntries(Object.entries(s.on).filter(([, v]) => typeof v === 'boolean')) as Record<string, boolean> : {}
    // The MCP servers it needs, and the preset this project uses.
    const mcps = Array.isArray(s.mcps) && s.mcps.length && s.mcps.every(m => typeof m === 'string' && m.trim()) ? (s.mcps as string[]) : undefined
    const preset = typeof s.preset === 'string' && s.preset ? s.preset : undefined
    return { ...(WEIGHTS.includes(s.weight as Weight) ? { weight: s.weight as Weight } : {}), ...(Object.keys(on).length ? { on } : {}), ...(mcps ? { mcps } : {}), ...(preset ? { preset } : {}) }
  } catch {
    return {}
  }
}

async function saveSwitches($: $, scope: Scope, s: Switches): Promise<string | undefined> {
  const dir = await sentinelDir($, scope)
  if (!dir) return noDir($, scope)
  // The project's switches are committed with the code, so the folder's ignore file lets them through.
  if (scope === 'project') await $.fs.write(`${dir}/.gitignore`, IGNORE)
  // The needed MCPs and the preset in use stay, unless this change names them.
  const was = await switches($, scope)
  const keep = { ...(!('mcps' in s) && was.mcps ? { mcps: was.mcps } : {}), ...(!('preset' in s) && was.preset ? { preset: was.preset } : {}) }
  await $.fs.write(`${dir}/library.json`, `${JSON.stringify({ ...s, ...keep }, null, 2)}\n`)
  void after($)
}

// The Library as it stands: its flows and instructions, the three switches files, the weight in force and what is on.
// using: the preset this project uses, missing when it isn't on this computer.
async function libraryNow($: $) {
  const { flows, instructions } = await loadLibrary($)
  const items = insItems(instructions)
  const project = await switches($, 'project')
  const preset = await switches($, 'preset')
  const personal = await switches($, 'personal')
  const using = project.preset ? { name: project.preset, ...(presetIn ? preset : { missing: true as const }) } : undefined
  return { flows, items, project, preset, personal, using, ...libraryOn([...items, ...flows], project, personal, preset) }
}

// The Library as the dashboard reads it, kept for the snapshot as last read.
let librarySeen: LibraryView | undefined
async function libraryView($: $): Promise<LibraryView> {
  const l = await libraryNow($)
  const tools = (await $.tool.list().catch(() => [])).map(t => t.name)
  const presets = await loadPresets($)
  const need = await needed($)
  return (librarySeen = {
    weight: l.weight, project: l.project, personal: l.personal,
    instructions: l.items.map(x => ({ ...x, on: l.on.includes(x.name) })),
    flowsOn: Object.fromEntries(l.flows.map(f => [f.name, l.on.includes(f.name)])),
    presets: presets.map(p => presetView(p, l, tools)),
    mcps: mcpStates(need.map(x => x.name), tools).map((s, i) => ({ ...s, scope: need[i]!.scope })),
    servers: serverList(tools),
    ...(l.using ? { using: l.using } : {}),
  })
}

// The MCP servers needed here: this project's, then the preset's in use, then every project's, each once (case aside)
// under the closest place that lists it.
async function needed($: $): Promise<{ name: string; scope: Scope }[]> {
  const out: { name: string; scope: Scope }[] = []
  for (const scope of ['project', 'preset', 'personal'] as const) {
    for (const name of (await switches($, scope)).mcps ?? []) if (!out.some(x => x.name.toLowerCase() === name.toLowerCase())) out.push({ name, scope })
  }
  return out
}

// The system prompt's section. While a plan runs: the always instructions it was locked with. Otherwise no plan is
// locked, so the Library as it is now gives its always and its draft instructions.
// ponytail: reads the Library's files on every render while no plan runs; cache them if that shows.
async function promptSection($: $): Promise<string> {
  const r = await read($, run)
  const running = isUnfinished(r)
  const l = running ? undefined : await libraryNow($)
  const told = l ? planLibrary(l).told : r.library?.told ?? []
  const at = (m: InstructionAt) => told.filter(x => x.at === m)
  const text = librarySection(at('always'), running ? [] : [...at('draft'), ...((await parallelOn($)) ? [PARALLEL_DRAFT] : [])])
  // While no plan runs, each item's name and switch, so an ask that names one ("the overseer") reaches it, and the
  // presets Claude can pick from for the next plan.
  const items = l ? `The Library's items here, for "library" on or off: ${[...l.items, ...l.flows].filter(x => x.name !== STATE_SETTINGS && x.name !== WORKFLOWS).map(x => `${x.name} ${l.on.includes(x.name) ? 'on' : 'off'}`).join(', ')}.` : ''
  return [text, items, l ? await presetLines($, l).catch(() => '') : ''].filter(Boolean).join('\n')
}

// What a new plan is locked with: the weight, every item on, and the instructions on that Claude is told.
// pick: the preset Claude picked for the plan, which a draft keeps as it is rebuilt.
function planLibrary(l: { weight: Weight; on: string[]; items: Omit<LibraryItem, 'on'>[]; project?: Switches; preset?: Switches; personal?: Switches; settings?: PlanSetting[]; pick?: PresetPick }): PlanLibrary {
  const told = l.items.filter(x => x.kind === 'told' && l.on.includes(x.name))
  const mcps = [l.project, l.preset, l.personal].reduce<string[]>((xs, s) => addMcps(xs, s?.mcps ?? []), [])
  return { weight: l.weight, on: l.on, told: told.map(toldEntry), ...(l.on.includes(STATE_SETTINGS) ? { states: planStates(l.items, l.weight, l.on, handOf(l.items, l.project, l.personal, l.preset)) } : {}), ...(l.settings?.length ? { settings: l.settings } : {}), mcps, ...(l.pick ? { preset: l.pick } : {}) }
}

// A flow (it has states) or an instruction, saved to the project or the user's own folder, and trusted. A name serves
// one item across both kinds, so a name the other kind has is refused; an item of the same kind is replaced.
async function saveItem($: $, raw: unknown, scope: Scope): Promise<{ ok: boolean; text: string }> {
  const kind: Kind = raw && typeof raw === 'object' && 'text' in raw && !('states' in raw) ? 'instruction' : 'flow'
  const f = kind === 'flow' ? flowOf(raw) : instructionOf(raw)
  if (typeof f === 'string') return { ok: false, text: f }
  const { flows, instructions } = await loadLibrary($)
  if ((kind === 'flow' ? [...BUILTINS, ...instructions] : flows).some(x => x.name === f.name)) {
    return { ok: false, text: `${nameTaken(f.name, kind === 'flow' ? 'instruction' : 'flow')} Flows and instructions need names of their own.` }
  }
  const dir = await itemDir($, kind, scope)
  if (!dir) return { ok: false, text: await noDir($, scope) }
  // Project items are committed with the code, so the folder's ignore file lets them through.
  if (scope === 'project') await $.fs.write(`${await $.session.root()}/.sentinel/.gitignore`, IGNORE)
  await $.fs.write(`${dir}/${f.name}.json`, `${JSON.stringify(f, null, 2)}\n`)
  await trust($, `${dir}/${f.name}.json`, f)
  await loadLibrary($)
  void after($)
  return { ok: true, text: `Saved the ${kind} "${f.name}" to ${shownDir(scope, kind)}/${f.name}.json.` }
}

// $.fs has no delete, so Node does it, as the dashboard needs Node anyway. The path goes in as an argument. A name
// serves one item, so the flow or the instruction of that name goes.
const rm = ($: $, file: string) => $.process.run(['node', '-e', 'require("fs").rmSync(process.argv[1], { force: true })', file], { timeoutMs: 10_000 }).then(x => x.exitCode === 0, () => false)
async function deleteItem($: $, name: string, scope: Scope): Promise<{ ok: boolean; text: string }> {
  for (const kind of ['flow', 'instruction'] as const) {
    const dir = await itemDir($, kind, scope)
    const file = `${dir}/${name}.json`
    if (!dir || !/^[a-z0-9][a-z0-9-]*$/.test(name) || !(await $.fs.exists(file).catch(() => false))) continue
    const ok = await rm($, file)
    if (ok) await trust($, file)
    await loadLibrary($)
    void after($)
    return ok ? { ok, text: `Deleted the ${kind} "${name}" from ${shownDir(scope, kind)}.` } : { ok, text: `Sentinel couldn't delete ${shownDir(scope, kind)}/${name}.json. Delete it by hand.` }
  }
  return { ok: false, text: `There is no flow or instruction "${name}" ${scopeWords(scope)}.` }
}

const scopeWords = (scope: Scope) => (scope === 'project' ? 'for this project' : scope === 'preset' ? `in the preset ${presetIn}` : 'for every project')
// Where an item comes from, as /sentinel library and Claude hear it.
const placeOf = (scope: LibraryScope) => (scope === 'personal' ? 'every project' : scope === 'preset' ? `preset ${presetIn}` : scope)
type Reply = { ok: boolean; text: string }
const no = (text: string): Reply => ({ ok: false, text })
const noItem = (name: string) => no(`There is no instruction or flow "${name}". /sentinel library lists them.`)

// /sentinel on|off <name> [preset|everywhere]: one item's switch, for this project, the preset in use or every project.
// null (the dashboard's reset) takes the switch out, so the item follows the weight and the farther places again.
async function switchNow($: $, name: string, on: boolean | null, scope: Scope): Promise<Reply> {
  const l = await libraryNow($)
  const all = [...l.items, ...l.flows]
  const item = all.find(x => x.name === name)
  if (!item) return noItem(name)
  const was = l[scope]
  const { [name]: _gone, ...rest } = was.on ?? {}
  const keep = on === null ? rest : { ...rest, [name]: on }
  const next: Switches = { ...(was.weight ? { weight: was.weight } : {}), ...(Object.keys(keep).length ? { on: keep } : {}) }
  const why = await saveSwitches($, scope, next)
  if (why) return no(why)
  const s = { project: l.project, preset: l.preset, personal: l.personal, [scope]: next }
  const now = libraryOn(all, s.project, s.personal, s.preset).on.includes(name)
  if (on === null) return { ok: true, text: `${name} has no switch ${scopeWords(scope)} now, so it is ${now ? 'on' : 'off'}.` }
  // A closer place decides it: the preset when this project alone would let the switch stand.
  const by = scope === 'personal' && presetIn && libraryOn(all, l.project, next).on.includes(name) === on ? `The preset ${presetIn} decides it here` : "This project's switches decide it"
  const stays = now === on ? '' : item.trusted ? ` ${by}, so it stays ${now ? 'on' : 'off'}.` : ` It stays off until you trust it: /sentinel trust ${name}.`
  return { ok: true, text: `${name} is ${on ? 'on' : 'off'} ${scopeWords(scope)}.${stays}` }
}

// /sentinel mcp: the MCP servers needed here, with their state and the place that lists each, and mcp add|drop <server>
// [preset|everywhere] for this project's list, the preset's in use or every project's. A name keeps the user's
// spelling, and two that differ only in case are one.
async function mcpCommand($: $, rest: string): Promise<string> {
  const [verb = '', ...words] = rest.split(/\s+/).filter(Boolean)
  const scope = words.length > 1 && /^(preset|everywhere)$/.test(words.at(-1)!) ? scopeOf(words.pop()) : 'project'
  const name = words.join(' ')
  const tools = (await $.tool.list().catch(() => [])).map(t => t.name)
  const has = `This session has: ${serverList(tools).map(s => s.name).join(', ') || 'no MCP servers'}.`
  if (!verb) {
    const need = await needed($)
    if (!need.length) return `This project needs no MCP servers. /sentinel mcp add <server> adds one. ${has}`
    const word = { connected: 'connected', 'sign-in': 'needs sign-in', missing: 'not connected in this session' }
    const using = (await switches($, 'project')).preset
    const from = (s: Scope) => (s === 'project' ? '' : `from ${s === 'preset' ? using : 'every project'}, `)
    return `This project needs: ${mcpStates(need.map(x => x.name), tools).map((s, i) => `${s.name} (${from(need[i]!.scope)}${word[s.state]})`).join(', ')}. ${has}`
  }
  if (verb !== 'add' && verb !== 'drop') return 'Use /sentinel mcp, /sentinel mcp add <server> or /sentinel mcp drop <server>. Add preset or everywhere after it for the preset in use or every project.'
  if (!name) return `Name the server: /sentinel mcp ${verb} <server>, as /mcp lists it.`
  if (!(await sentinelDir($, scope))) return noDir($, scope)
  const whose = scope === 'project' ? "this project's list" : scope === 'preset' ? `the preset ${(await switches($, 'project')).preset}'s list` : "every project's list"
  const sw = await switches($, scope)
  const list = sw.mcps ?? []
  const same = list.find(m => m.toLowerCase() === name.toLowerCase())
  if (verb === 'add') {
    if (same) return `${same} is already on ${whose}.`
    if (name.length > 100) return 'That name is over 100 characters.'
    const why = await saveSwitches($, scope, { ...sw, mcps: [...list, name] })
    if (why) return why
    const st = mcpStates([name], tools)[0]!.state
    return `${name} is on ${whose}. ${st === 'connected' ? 'It is connected.' : st === 'sign-in' ? "It needs you to sign in, so plans here won't lock until you do." : "It isn't connected in this session, so plans here won't lock until it is."}`
  }
  if (!same) return `${name} isn't on ${whose}.`
  const left = list.filter(m => m !== same)
  return (await saveSwitches($, scope, { ...sw, mcps: left.length ? left : undefined })) ?? `${same} is off ${whose}.`
}

// ---- presets: folders in ~/.sentinel/presets/<name>/ that a project points at, between it and every project ----

const BUILTIN_NAMES = [...BUILTINS, ...BUILTIN_FLOWS].map(x => x.name)
const PRESET_HOW = (verb: string) => `Name it: /sentinel preset ${verb} <name>, in letters, digits and -. new, move, delete and none can't be names.`
const noPreset = (name: string) => no(`There is no preset "${name}" on this computer. /sentinel preset lists them.`)
const and = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}` : xs[0] ?? '')
const plural = (n: number, one: string, many = `${one}s`) => (n === 1 ? one : many)
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e))

const presetDir = async ($: $) => {
  const dir = await sentinelDir($, 'personal')
  return dir ? `${dir}/presets` : undefined
}
// A preset's folder, when it is on this computer: its library.json makes it one.
async function presetAt($: $, name: string | undefined): Promise<string | undefined> {
  const dir = await presetDir($)
  return dir && name && presetName(name) === name && (await $.fs.exists(`${dir}/${name}/library.json`).catch(() => false)) ? `${dir}/${name}` : undefined
}
// This project's pointer: a name sets it, undefined takes it out. Nothing else in the file changes.
const point = async ($: $, name?: string) => saveSwitches($, 'project', { ...(await switches($, 'project')), preset: name })
const trustMap = async ($: $) => ((await $.store.get(TRUSTED).catch(() => undefined)) ?? {}) as Record<string, string>

// The presets on this computer, each with its switches and its items as their files hold them. An item is trusted as
// the Library's are: a file Sentinel saved here, unchanged since.
// ponytail: a file that doesn't read as an item is left out without a word; list them if people trip on it.
type Held<T> = T & { trusted: boolean }
type SavedPreset = { name: string; sw: Switches; instructions: Held<InstructionDef>[]; flows: Held<FlowDef>[] }
async function loadPresets($: $): Promise<SavedPreset[]> {
  const dir = await presetDir($)
  const t = await trustMap($)
  const out: SavedPreset[] = []
  for (const e of dir ? await $.fs.list(dir).catch(() => []) : []) {
    const at = await presetAt($, e.kind === 'dir' ? e.name : undefined)
    if (!at) continue
    async function items<T extends { name: string }>(kind: Kind, of: (raw: unknown) => T | string): Promise<Held<T>[]> {
      const got: Held<T>[] = []
      for (const f of await $.fs.list(`${at}/${DIRS[kind]}`).catch(() => [])) {
        const file = `${at}/${DIRS[kind]}/${f.name}`
        if (f.kind !== 'file' || !f.name.endsWith('.json')) continue
        let x: T | string
        try {
          x = of({ ...JSON.parse(String(await $.fs.read(file))), name: f.name.slice(0, -5) })
        } catch {
          continue
        }
        if (typeof x !== 'string') got.push({ ...x, trusted: t[file] === JSON.stringify(x) })
      }
      return got
    }
    out.push({ name: e.name, sw: await switchesAt($, `${at}/library.json`), instructions: await items('instruction', instructionOf), flows: await items('flow', flowOf) })
  }
  return out
}

// What the user's change did to the Library: the snapshot again, and the page and the band redrawn.
const changed = async ($: $) => {
  await loadLibrary($)
  wrote.library = -Infinity
  void after($)
}

// /sentinel preset new <name>: an empty preset, which this project then uses.
async function newPreset($: $, typed: string): Promise<Reply> {
  const name = presetName(typed)
  if (!name) return no(PRESET_HOW('new'))
  const dir = await presetDir($)
  if (!dir) return no(NO_HOME)
  if (await presetAt($, name)) return no(`There is already a preset ${name}. /sentinel preset ${name} uses it.`)
  await $.fs.write(`${dir}/${name}/library.json`, '{}\n')
  const why = await point($, name)
  if (why) return no(why)
  await changed($)
  return { ok: true, text: `Made the preset ${name} in ~/.sentinel/presets/${name}/, empty. This project uses it now: add preset after /sentinel on, off or weight to change it.` }
}

// /sentinel preset <name>: this project points at it. Nothing is copied.
async function usePreset($: $, name: string): Promise<Reply> {
  if (!(await presetAt($, name))) return noPreset(name)
  const why = await point($, name)
  if (why) return no(why)
  await changed($)
  const states = mcpStates((await needed($)).map(x => x.name), (await $.tool.list().catch(() => [])).map(t => t.name))
  const problem = mcpProblem(states)
  const waiting = states.filter(s => s.state !== 'connected').length
  return {
    ok: true,
    text: `Using ${name} here. Its settings sit under this project's own, which still win.${problem ? ` ${problem.slice(0, -1)}, so plans here won't lock until ${waiting > 1 ? 'they are' : 'it is'}.` : ''} /sentinel preset none stops using it.`,
  }
}

// A preset Claude picks with define: the project points at it, as /sentinel preset does, and the plan is built on it. A
// pick that loosens the rules needs the user's words naming it. The pointer goes back if the define is refused.
async function pickPreset($: $, raw: PlanInput, i: PlanInput, label: string, user: boolean, signal: AbortSignal | undefined, agreed: boolean): Promise<Result> {
  const deny = (text: string) => record($, { deny: text }, { kind: 'plan', label, denied: true })
  const want = String(i.preset).trim()
  const none = want.toLowerCase() === 'none'
  const name = none ? undefined : presetName(want)
  const rest: PlanInput = { ...raw, preset: undefined }
  if (!none && !(name && (await presetAt($, name)))) {
    const all = (await loadPresets($)).map(p => p.name).sort()
    return deny(`There is no preset "${want}" on this computer. ${all.length ? `These are: ${and(all)}.` : 'There are none yet.'}`)
  }
  const before = await libraryNow($)
  const was = before.project.preset
  if (was === name) return planCall($, rest, user, signal, agreed)
  const why = i.reason?.trim().slice(0, 200)
  const quote = i.quote?.trim().slice(0, 200)
  if (!why && !quote) return deny('preset needs "reason": one line on why it fits this plan.')
  // Compute candidate post-pick state in memory before touching .sentinel/library.json so an unauthorized pick never writes to disk.
  const { flows: nextFlows, instructions: nextIns } = await loadLibrary($, name ?? null)
  const presetDirPath = await sentinelDir($, 'preset', name ?? null)
  const nextPresetSw = presetDirPath ? await switchesAt($, `${presetDirPath}/library.json`) : {}
  const nextOn = libraryOn([...insItems(nextIns, name), ...nextFlows], { ...before.project, preset: name }, before.personal, nextPresetSw)
  const loose = pickLoosens(before, nextOn)
  // Words recorded as the user's are checked even on a pick that only adds rules.
  if (loose.length || quote) {
    const wrong = notAsked((await saidNow($)).messages.at(-1)?.text, quote, { names: name ? [name] : [...(was ? [was] : []), 'preset'], looser: loose.length > 0 })
    if (wrong) {
      return deny(loose.length
        ? `Picking ${name ?? 'no preset'} loosens the rules here: ${loose.join(', and ')}. ${quote ? `${wrong} ` : ''}Ask the user, then send define again with "quote": their words naming ${name ?? was ?? 'it'}.`
        : `${wrong} Or send define again with "reason" in place of "quote".`)
    }
  }
  const failed = await point($, name)
  if (failed) return deny(failed)
  const back = async () => {
    await point($, was)
    await changed($)
  }
  const out = await planCall($, rest, user, signal, agreed, { name: name ?? 'none', ...(was ? { was } : {}), ...(quote ? { quote } : { why: why! }) }).catch(async e => {
    await back()
    throw e
  })
  if ('deny' in out && out.deny !== undefined) {
    await back()
    return out
  }
  await changed($)
  // A plan signed off in plan mode locks at once, with no draft card, so the toast is where the user sees the pick.
  $.ui.toast(`Sentinel: Claude ${name ? `picked the preset ${name}` : `stopped using the preset ${was}`} for this plan. Undo: /sentinel preset ${was ?? 'none'}`)
  return out
}

// The presets, for Claude to pick one with define while no plan runs: each with what it would change here.
async function presetLines($: $, l: Awaited<ReturnType<typeof libraryNow>>): Promise<string> {
  const list = await loadPresets($)
  if (!list.length) return ''
  const using = l.project.preset
  const line = (p: SavedPreset) => {
    const v = presetView(p, l, [])
    const own = p.name === using ? [] : [...p.instructions, ...p.flows].filter(x => x.trusted).map(x => x.name)
    const on = [...v.preview.turnsOn, ...own]
    const said = [p.sw.weight ? `weight ${p.sw.weight}` : '', on.length ? `turns on ${on.join(', ')}` : '', v.preview.turnsOff.length ? `turns off ${v.preview.turnsOff.join(', ')}` : '', p.sw.mcps?.length ? `needs ${p.sw.mcps.join(', ')}` : '']
    return `- ${p.name}: ${said.filter(Boolean).join('; ') || 'nothing set yet'}`
  }
  return [
    `Presets on this computer, this project using ${using ?? 'none'}:`,
    ...list.map(line),
    'When another fits the plan you draft better, send "preset" with define and a "reason". One that turns rules off or lightens the weight needs "quote", the user\'s words naming it.',
  ].join('\n')
}

// /sentinel preset none: the pointer goes, and with it the preset's settings here. Nothing is deleted.
async function noneNow($: $): Promise<Reply> {
  const name = (await switches($, 'project')).preset
  if (!name) return no('This project uses no preset.')
  const why = await point($, undefined)
  if (why) return no(why)
  await changed($)
  return { ok: true, text: `${name} no longer applies here. Nothing was deleted.` }
}

// /sentinel preset move <name>: this project's own weight, switches, needed MCPs and items go into the preset (made if
// new), and the project then uses it. The project sat above the preset, so its choices win there (moveInto says how),
// and each item keeps its trust. The preset is written first and the project's copies go after, so a failure leaves
// two copies, never none.
async function movePreset($: $, typed: string): Promise<Reply> {
  const name = presetName(typed)
  if (!name) return no(PRESET_HOW('move'))
  const dir = await presetDir($)
  if (!dir) return no(NO_HOME)
  const { flows, instructions } = await loadLibrary($)
  const ins = instructions.filter(x => x.scope === 'project').sort((a, b) => a.name.localeCompare(b.name))
  const fl = flows.filter(x => x.scope === 'project').sort((a, b) => a.name.localeCompare(b.name))
  const project = await switches($, 'project')
  const switched = Object.keys(project.on ?? {}).length
  if (!project.weight && !switched && !project.mcps?.length && !ins.length && !fl.length) return no('This project has no settings of its own to move.')
  const at = `${dir}/${name}`
  const fresh = !(await presetAt($, name))
  const t = await trustMap($)
  try {
    for (const [kind, xs] of [['instruction', ins], ['flow', fl]] as const) {
      for (const x of xs) {
        // A flow's weights are the Library's, never the file's.
        const def = kind === 'flow' ? { ...defOf(x), weights: undefined } : defOf(x)
        const file = `${at}/${DIRS[kind]}/${x.name}.json`
        await $.fs.write(file, `${JSON.stringify(def, null, 2)}\n`)
        await trust($, file, t[x.file] === JSON.stringify(def) ? def : undefined)
      }
    }
    const was = fresh ? {} : await switchesAt($, `${at}/library.json`)
    await $.fs.write(`${at}/library.json`, `${JSON.stringify(moveInto(was, project, BUILTIN_NAMES), null, 2)}\n`)
  } catch (e) {
    return no(`Sentinel couldn't write the preset ${name}, so this project keeps its settings: ${errText(e)}`)
  }
  for (const x of [...ins, ...fl]) {
    if (await rm($, x.file)) await trust($, x.file)
  }
  const used = project.preset === name
  const why = await saveSwitches($, 'project', { preset: name, mcps: undefined })
  await changed($)
  const what = and([
    project.weight ? 'the weight' : '',
    switched ? `${switched} ${plural(switched, 'switch', 'switches')}` : '',
    ins.length ? `the ${plural(ins.length, 'instruction')} ${and(ins.map(x => x.name))}` : '',
    fl.length ? `the ${plural(fl.length, 'flow')} ${and(fl.map(x => x.name))}` : '',
    project.mcps?.length ? `the ${plural(project.mcps.length, 'MCP')} ${and(project.mcps)}` : '',
  ].filter(Boolean))
  const then = fresh ? ' This project uses it now, and works as it did.' : `${used ? '' : ' This project uses it now.'} Where ${name} set the same thing, this project's choice replaced it.`
  return { ok: true, text: `Moved this project's settings into ${fresh ? 'the new preset ' : ''}${name}: ${what}.${then}${why ? ` ${why}` : ''}` }
}

// /sentinel preset delete <name>: the folder, and its items' trust so a later file at the same path starts untrusted.
// A project that used it runs on its own settings and every project's; this one stops pointing at it.
const rmDir = ($: $, dir: string) => $.process.run(['node', '-e', 'require("fs").rmSync(process.argv[1], { recursive: true, force: true })', dir], { timeoutMs: 10_000 }).then(x => x.exitCode === 0, () => false)
async function forgetUnder($: $, dir: string): Promise<void> {
  const t = await trustMap($)
  await $.store.set(TRUSTED, Object.fromEntries(Object.entries(t).filter(([k]) => !k.startsWith(`${dir}/`))))
}
async function deletePreset($: $, typed: string): Promise<Reply> {
  const name = presetName(typed)
  const at = await presetAt($, name)
  if (!name || !at) return noPreset(typed)
  if (!(await rmDir($, at))) return no(`Sentinel couldn't delete ~/.sentinel/presets/${name}/. Delete it by hand.`)
  await forgetUnder($, at)
  const used = (await switches($, 'project')).preset === name
  if (used) await point($, undefined)
  await changed($)
  return { ok: true, text: `Deleted the preset ${name}, with its own instructions and flows.${used ? " This project used it, so it runs on its own settings and every project's now." : ''}` }
}

// The page's Import: a file the user picked, written out as a preset folder if it reads as one. Sentinel didn't make
// it here, so its items stay untrusted and nothing in it runs. It never replaces a preset. swap: the user's choice of
// another server in place of one of its MCPs, or null to leave one out, written into this copy.
async function importPreset($: $, fileName: string, content: string, swap?: Record<string, string | null>): Promise<Reply> {
  const name = presetName(fileName.replace(/\.json$/i, ''))
  const dir = await presetDir($)
  if (!name) return no(`Sentinel couldn't import ${fileName}: its name needs letters or digits, and can't be new, move, delete or none.`)
  if (!dir) return no(NO_HOME)
  let raw: unknown
  try {
    raw = JSON.parse(content)
  } catch (e) {
    return no(`Sentinel couldn't import ${fileName}: it isn't JSON (${errText(e)}).`)
  }
  const p = presetOf(raw, name)
  if (typeof p === 'string') return no(`Sentinel couldn't import ${fileName}: ${p}`)
  if (await presetAt($, name)) return no(`There is already a preset ${name}. Delete it first, or rename the file.`)
  const at = `${dir}/${name}`
  await forgetUnder($, at)
  for (const x of p.instructions ?? []) await $.fs.write(`${at}/instructions/${x.name}.json`, `${JSON.stringify(x, null, 2)}\n`)
  for (const f of p.flows ?? []) await $.fs.write(`${at}/flows/${f.name}.json`, `${JSON.stringify(f, null, 2)}\n`)
  // library.json last: it makes the folder a preset.
  const mcps = withSwap(p.mcps ?? [], swap)
  await $.fs.write(`${at}/library.json`, `${JSON.stringify({ ...(p.weight ? { weight: p.weight } : {}), ...(p.on ? { on: p.on } : {}), ...(mcps.length ? { mcps } : {}) }, null, 2)}\n`)
  await changed($)
  return { ok: true, text: `Imported the preset ${name}. Sentinel didn't make it on this computer, so its instructions and flows stay off until you trust each one. Read its flows' checks first: they are shell commands.` }
}

// /sentinel preset, with new <name>, move <name>, delete <name>, none or a preset's name.
async function presetCommand($: $, rest: string): Promise<string> {
  const [verb = '', ...words] = rest.split(/\s+/)
  const name = words.join(' ')
  const v = verb.toLowerCase()
  if (v === 'new') return (await newPreset($, name)).text
  if (v === 'move') return (await movePreset($, name)).text
  if (v === 'delete') return (await deletePreset($, name)).text
  if (v === 'none' && !name) return (await noneNow($)).text
  if (rest) return (await usePreset($, presetName(rest) ?? rest)).text
  const list = await loadPresets($)
  if (!list.length) return "No presets yet. /sentinel preset new <name> makes an empty one, and /sentinel preset move <name> makes one from this project's settings."
  const using = (await switches($, 'project')).preset
  return `Presets: ${list.map(p => `${p.name}${p.name === using ? ' (in use here)' : ''}`).join(', ')}. /sentinel preset <name> uses one, /sentinel preset new <name> makes an empty one, and /sentinel preset move <name> moves this project's settings into one.`
}

// A preset as the Library page shows it: what it holds, each MCP's state here, the file Export gives, and what
// pointing this project at it would turn on and off (the presets' own items left out).
function presetView(p: SavedPreset, l: Awaited<ReturnType<typeof libraryNow>>, tools: string[]): PresetView {
  const base = [...l.items, ...l.flows].filter(x => x.scope !== 'preset')
  const now = l.on.filter(n => base.some(x => x.name === n))
  const then = libraryOn(base, l.project, l.personal, p.sw).on
  const bare = <T extends { trusted: boolean }>({ trusted: _t, ...x }: T) => x
  const { name: _name, ...raw } = presetFrom(p.sw, { instructions: p.instructions.map(bare), flows: p.flows.map(bare) }, p.name)
  return {
    name: p.name, file: `~/.sentinel/presets/${p.name}/`, raw, trusted: [...p.instructions, ...p.flows].every(x => x.trusted),
    ...(p.sw.weight ? { weight: p.sw.weight } : {}), on: p.sw.on ?? {},
    instructions: p.instructions.map(x => ({ name: x.name, at: x.at, text: x.text, trusted: x.trusted })),
    flows: p.flows.map(f => ({ name: f.name, ...(f.description ? { description: f.description } : {}), checks: f.states.flatMap(s => (s.check ? [s.check] : [])), trusted: f.trusted })),
    mcps: mcpStates(p.sw.mcps ?? [], tools),
    preview: { turnsOn: then.filter(n => !now.includes(n)), turnsOff: now.filter(n => !then.includes(n)) },
  }
}

// /sentinel weight light|standard|thorough [preset|everywhere]. The weight decides that file's built-ins, so their
// switches go.
async function weightNow($: $, weight: string, scope: Scope): Promise<Reply> {
  if (!(WEIGHTS as readonly string[]).includes(weight)) return no('Use /sentinel weight light, standard or thorough. Add preset or everywhere after it for the preset in use or every project.')
  const l = await libraryNow($)
  const builtins = [...BUILTINS, ...BUILTIN_FLOWS].map(x => x.name)
  const why = await saveSwitches($, scope, withWeight(l[scope], weight as Weight, builtins))
  if (why) return no(why)
  // The closest place with a weight wins.
  const closer = scope === 'project' ? undefined : l.project.weight ? ['This project', l.project.weight] : scope === 'personal' && l.preset.weight ? [`The preset ${presetIn}`, l.preset.weight] : undefined
  const over = closer ? ` ${closer[0]} picked ${closer[1]}, which wins here.` : ''
  return { ok: true, text: `The weight is ${weight} ${scopeWords(scope)}.${over || ' The built-ins follow it; your own items keep their switches.'}` }
}

// /sentinel trust <name> (or flow trust <name>): a file Sentinel didn't save here, trusted as it is now.
async function trustNow($: $, name: string): Promise<Reply> {
  const { flows, instructions } = await loadLibrary($)
  const flow = flows.find(x => x.name === name)
  const found = flow ?? instructions.find(x => x.name === name)
  if (!found && !BUILTINS.some(b => b.name === name)) return noItem(name)
  if (!found || found.scope === 'built-in') return no(`${name} is built in, so there is nothing to trust.`)
  // A flow's weights are the Library's; an instruction's come from its file, so they count as what was trusted.
  await trust($, found.file, flow ? { ...defOf(found), weights: undefined } : defOf(found))
  const on = (await libraryNow($)).on.includes(name)
  void after($)
  const then = flow && on ? ` It adds itself ${ruleText(flow.when)}.` : ` It is ${on ? 'on' : `off: /sentinel on ${name} turns it on`}.`
  return { ok: true, text: `Trusted ${shownDir(found.scope, flow ? 'flow' : 'instruction')}/${name}.json as it is now.${then}` }
}

// The dashboard's "Also make it this project's default" at the lock: the project's switches set so the Library
// resolves to the plan's copy. Only the switches that differ from what the weight and the user's default give are kept.
async function keepAsProject($: $, pl: PlanLibrary): Promise<string | undefined> {
  const l = await libraryNow($)
  const all = [...l.items, ...l.flows]
  const base = libraryOn(all, { weight: pl.weight }, l.personal, l.preset).on
  const on = Object.fromEntries(all.filter(x => base.includes(x.name) !== pl.on.includes(x.name)).map(x => [x.name, pl.on.includes(x.name)]))
  return saveSwitches($, 'project', { weight: pl.weight, ...(Object.keys(on).length ? { on } : {}) })
}

// A flow, or an instruction (text and at in place of states), the model drafted: held until the user saves or
// discards it.
async function draftFlow($: $, i: PlanInput, label: string): Promise<Result> {
  const kind: Kind = !i.states?.length && (i.text !== undefined || i.at !== undefined) ? 'instruction' : 'flow'
  const f = kind === 'instruction'
    ? instructionOf({ name: i.name, description: i.description, at: i.at, files: i.files, text: i.text })
    : flowOf({ name: i.name, description: i.description, when: i.when, states: i.states })
  if (typeof f === 'string') return record($, { deny: f }, { kind: 'plan', label, denied: true })
  const lib = await loadLibrary($).catch(() => undefined)
  const taken = ('states' in f ? lib?.flows : insItems(lib?.instructions ?? []))?.find(x => x.name === f.name)
  const asked = flowAsk
  flowAsk = undefined
  await change($, r => ({ ...r, flowDraft: { ...f, ...(asked ? { asked } : {}) } }))
  $.ui.toast(`Sentinel: Claude drafted the ${kind} "${f.name}". Save it from the band above the prompt`)
  const bare = 'states' in f ? f.states.filter(s => !s.check && !s.wait).map(s => s.id) : []
  const dir = DIRS[kind]
  return record($, {
    result: `Sentinel holds the ${kind} "${f.name}" for the user. They save it from the band above the prompt or the dashboard, to this project (.sentinel/${dir})${presetIn ? `, the preset ${presetIn} (~/.sentinel/presets/${presetIn}/${dir})` : ''} or every project (~/.sentinel/${dir})${taken ? `, where it replaces the ${placeOf(taken.scope)} ${kind} of that name` : ''}. Show it to them in your reply, then stop and wait.`
      + (bare.length ? ` ${bare.join(', ')} ${bare.length > 1 ? 'have' : 'has'} no check and no wait, so nothing would show ${bare.length > 1 ? 'they are' : 'it is'} done; say so.` : ''),
  }, { kind: 'plan', label })
}

// /sentinel library (or flows): the weight, then each instruction and flow with its switch.
async function libraryList($: $): Promise<string> {
  const v = await libraryView($)
  const mark = (on?: boolean) => (on ? 'on ' : 'off')
  const untrusted = (name: string) => ` Off until you trust it: Sentinel didn't save this file on this computer, or it changed since. Check it, then /sentinel trust ${name}.`
  const short = (t: string) => (t.length > 120 ? `${t.slice(0, 119)}…` : t)
  const from = v.project.weight ? 'set for this project' : v.using?.weight ? `from the preset ${v.using.name}` : v.personal.weight ? 'set for every project' : "Sentinel's default"
  return [
    `Weight: ${v.weight} (${from}).`,
    ...(v.using?.missing ? [`The preset ${v.using.name} isn't on this computer, so this project runs on its own settings and every project's.`] : []),
    'Instructions:',
    ...v.instructions.map(x => `${mark(x.on)} ${x.name} (${placeOf(x.scope)}, ${x.at}): ${x.title ?? x.description ?? short(x.text)}${x.trusted ? '' : untrusted(x.name)}`),
    'Flows:',
    ...(flowsSeen ?? []).map(f => `${mark(v.flowsOn[f.name])} ${f.name} (${placeOf(f.scope)}): ${f.description ? `${f.description} ` : ''}States: ${f.states.map(x => x.id).join(', ')}. Adds itself ${ruleText(f.when)}.`
      + (f.when && !f.trusted ? untrusted(f.name) : '')),
    'Switch one with /sentinel on <name> or /sentinel off <name>, and pick a weight with /sentinel weight light, standard or thorough. Add preset or everywhere after it to set it in the preset in use or for every project. Add a flow to a draft with /sentinel add <flow> start, end, before <state> or after <state>.',
  ].join('\n') + (flowBad.length ? `\nNot read: ${flowBad.join('; ')}` : '')
}

// The Library's /sentinel commands: typed by the user, or run for them by the plan tool's library action, with the same
// code either way. undefined: these words aren't one of them.
async function libraryCommand($: $, raw: string): Promise<string | undefined> {
  const args = raw.trim()
  const arg = args.toLowerCase()
  // flows is the list's older name.
  if (arg === 'library' || arg === 'flows') return libraryList($)
  if (arg === 'mcp' || arg.startsWith('mcp ')) return mcpCommand($, args.slice(3).trim())
  if (arg === 'preset' || arg.startsWith('preset ')) return presetCommand($, args.slice(6).trim())
  const sw = /^(on|off)\s+(\S+)(?:\s+(preset|everywhere))?$/.exec(arg)
  if (sw) return (await switchNow($, sw[2]!, sw[1] === 'on', scopeOf(sw[3]))).text
  const weight = /^weight\s+(\S+)(?:\s+(preset|everywhere))?$/.exec(arg)
  if (weight) return (await weightNow($, weight[1]!, scopeOf(weight[2]))).text
  const trusting = /^trust\s+(\S+)$/.exec(arg)
  if (trusting) return (await trustNow($, trusting[1]!)).text
  if (arg.startsWith('flow ')) return flowCommand($, arg.slice(5).trim())
  return undefined
}

// The three switches files as they read now, to tell whether a command changed one.
const switchesNow = async ($: $) => JSON.stringify(await Promise.all((['project', 'preset', 'personal'] as const).map(s => switches($, s))))

// The command that puts a change back, from the Library as it was before it. Nothing when no single command puts it back
// exactly: no command takes a switch or weight out, so a place that had none of its own would get one it never had.
function undoOf(words: string, l: Awaited<ReturnType<typeof libraryNow>>): string | undefined {
  const arg = words.toLowerCase()
  const at = (w?: string) => (w ? ` ${w}` : '')
  const sw = /^(on|off)\s+(\S+)(?:\s+(preset|everywhere))?$/.exec(arg)
  if (sw) {
    // This project is the closest place, so its switch set to the state now is the state now.
    const scope = scopeOf(sw[3]), had = l[scope].on?.[sw[2]!] ?? (scope === 'project' ? l.on.includes(sw[2]!) : undefined)
    return had === undefined ? undefined : `${had ? 'on' : 'off'} ${sw[2]}${at(sw[3])}`
  }
  const wt = /^weight\s+(\S+)(?:\s+(preset|everywhere))?$/.exec(arg)
  // A weight clears the place's own switches, which the weight command doesn't bring back.
  if (wt) {
    const own = l[scopeOf(wt[2])]
    return own.weight && !Object.keys(own.on ?? {}).length ? `weight ${own.weight}${at(wt[2])}` : undefined
  }
  const mcp = /^mcp\s+(add|drop)\s+(.+?)(?:\s+(preset|everywhere))?$/i.exec(words)
  if (mcp) return `mcp ${mcp[1]!.toLowerCase() === 'add' ? 'drop' : 'add'} ${mcp[2]}${at(mcp[3]?.toLowerCase())}`
  if (/^preset\s+(?!move\b|delete\b)/.test(arg)) return `preset ${l.project.preset ?? 'none'}`
  return undefined
}

// The plan tool's library action: a Library command Claude runs because the user asked for it in the chat. Their last
// message has to ask for it in so many words. Trust, saving a flow and deletes stay theirs.
async function libraryAction($: $, i: PlanInput, label: string): Promise<Result> {
  const words = String(i.command ?? '').trim().replace(/^\/?sentinel\s+/i, '')
  const l = await libraryNow($)
  const f = (await read($, run)).flowDraft
  const ask = libraryAsk(words, { weight: l.weight, ...(l.project.preset ? { preset: l.project.preset } : {}), ...(f ? { draft: { name: f.name, kind: 'states' in f ? 'flow' : 'instruction' } } : {}) })
  if (typeof ask === 'string') return record($, { deny: ask }, { kind: 'plan', label, denied: true })
  if (!ask.read) {
    const why = notAsked((await saidNow($)).messages.at(-1)?.text, i.quote, ask, l.project.preset)
    if (why) return record($, { deny: why }, { kind: 'plan', label, denied: true })
  }
  // The switches files and the flow Claude drafted, to tell whether the command changed anything.
  const now = async () => `${await switchesNow($)}${JSON.stringify((await read($, run)).flowDraft ?? null)}`
  const before = await now()
  const text = await libraryCommand($, words)
  if (text === undefined) return record($, { deny: NOT_LIBRARY }, { kind: 'plan', label, denied: true })
  if (ask.read || (await now()) === before) return record($, { result: text }, { kind: 'plan', label })
  $.ui.toast(`Sentinel: Claude ran /sentinel ${words}, as you asked`)
  const undo = undoOf(words, l)
  const running = isUnfinished(await read($, run)) ? ' The running plan keeps the Library it locked with; this counts from the next plan.' : ''
  const back = undo === undefined ? " There's no single command to put this back." : undo !== words.toLowerCase() ? ` Undo: /sentinel ${undo}` : ''
  return record($, { result: `${text}${running}${back}` }, { kind: 'plan', label })
}

// /sentinel add <flow> <where>, and Add here on the dashboard.
async function addNow($: $, raw: string): Promise<string> {
  const [name = '', at = '', state, ...more] = raw.split(/\s+/)
  const side = at === 'before' || at === 'after'
  if (!['start', 'end', 'before', 'after'].includes(at) || side !== !!state || more.length) return 'Use /sentinel add <flow> start, end, before <state> or after <state>.'
  const f = (await loadFlows($)).find(x => x.name === name)
  if (!f) return `There is no flow "${name}". /sentinel flows lists them.`
  // Its checks are shell commands, so a file Sentinel didn't save here runs nothing until the user reads and trusts it.
  if (!f.trusted) return `${name} is off until you trust it: Sentinel didn't save this file on this computer, or it changed since. Check it, then /sentinel trust ${name}.`
  const where = side ? `${at} ${state}` : `at the ${at}`
  return changeDraft($, held => addFlow(held, f, { at, state } as Where, `Added by you ${where}`), `Added ${name} ${where}.`)
}

// A change the user makes to the draft, without the model: Sentinel defines it again as it now stands. The checks of
// the states done before the lock passed when it was drafted, so they stand.
async function changeDraft($: $, edit: (held: PlanInput) => PlanInput | string, done: string): Promise<string> {
  const r = await read($, run)
  if (!r.draft || !r.held) return 'There is no draft. Flows go in while you check a draft, before you lock it.'
  const key = draftKey(r)
  const next = edit(r.held)
  if (typeof next === 'string') return next
  const proofs = Object.fromEntries(priorChecks(next).map(c => [c, { pass: true, sigText: '' }]))
  let why = ''
  await change($, x => {
    if (draftKey(x) !== key) return (why = 'The draft changed in the meantime. Try again.'), x
    const a = act(x, { ...next, action: 'define' }, now(), proofs, Date.now())
    if (!a.ok) why = a.text
    return a.ok ? a.run : x
  })
  return why || done
}

// /sentinel flow save project|preset|everywhere, or discard: what to do with the flow Claude drafted.
async function flowCommand($: $, arg: string): Promise<string> {
  const f = (await read($, run)).flowDraft
  if (arg === 'discard') {
    if (!f) return 'No flow draft to discard.'
    await change($, x => ({ ...x, flowDraft: undefined }))
    return `Discarded the ${'states' in f ? 'flow' : 'instruction'} draft "${f.name}".`
  }
  const name = /^trust (\S+)$/.exec(arg)?.[1]
  if (name) return (await trustNow($, name)).text
  const word = /^save (project|preset|everywhere)$/.exec(arg)?.[1]
  if (!word) return 'Use /sentinel flow save project, preset or everywhere, /sentinel flow trust <flow> or /sentinel flow discard.'
  return keepFlow($, scopeOf(word))
}

async function keepFlow($: $, scope: Scope): Promise<string> {
  const f = (await read($, run)).flowDraft
  if (!f) return 'No flow draft to save. Ask Claude for a flow first.'
  const { asked: _asked, ...flow } = f
  const out = await saveItem($, flow, scope)
  if (out.ok) await change($, x => ({ ...x, flowDraft: undefined }))
  void after($)
  return out.text
}

// The state an agent works on as a member: its own, or its parent's for a helper a member started.
async function memberOf($: $, r: Run, agent: string): Promise<string | undefined> {
  const own = memberByAgent(r, agent)
  if (own || !Object.keys(r.running ?? {}).length) return own
  return parentsOf(await agents($), agent).map(p => memberByAgent(r, p)).find(Boolean)
}
// An agent's parents, nearest first: a helper's helper works for the same member.
function parentsOf(all: { id: string; parentId?: string }[], id: string): string[] {
  const out: string[] = []
  for (let p = all.find(a => a.id === id)?.parentId; p && !out.includes(p); p = all.find(a => a.id === p)?.parentId) out.push(p)
  return out
}

// Parallel states: a ready state gets a worktree of the project as it is now, and one member agent working there.
async function brief($: $, i: PlanInput, label: string): Promise<Result> {
  const r = await read($, run)
  const why = briefRefusal(r, i, await parallelOn($))
  if (why) return record($, { deny: why }, { kind: 'plan', label, denied: true })
  const st = stateOf(r, i.to!.trim())!
  const repo = await repoFor($, st)
  if ('why' in repo) {
    return record($, { deny: `${st.id} can't get a member: ${repo.why}. The project folder isn't a git repository, so a member works in one repository, and all of its state's files must sit in it. Run ${st.id} in the main conversation when it comes up.` }, { kind: 'plan', label, denied: true })
  }
  const wt = await worktree($, st.id, repo)
  if ('deny' in wt) return record($, { deny: `Sentinel couldn't make a worktree for ${st.id}: ${wt.deny}` }, { kind: 'plan', label, denied: true })
  const named = (v: unknown) => (typeof v === 'string' && v.trim()) || undefined
  const type = named(i.agent), model = named(i.model), how = [type, model].filter(Boolean).join(', ') || undefined
  const spawned = await $.agent.spawn({
    prompt: memberPrompt(r, st, wt, i.brief!.trim()), description: `member ${st.id}`, name: wt.name, cwd: wt.outer,
    ...(type ? { subagentType: type } : {}), ...(model ? { model } : {}),
  })
    .catch((err: unknown) => ({ deny: err instanceof Error ? err.message : String(err), agentId: undefined }))
  // Core sets agentId. A spawn a hook answered carries none, and the list still finds the agent by its name.
  const agent = spawned.agentId ?? (spawned.deny === undefined ? (await agents($)).find(a => a.name === wt.name)?.id : undefined)
  if (!agent) {
    // Nothing was done in it yet, so the worktree goes.
    await dropCheckout($, wt)
    const why = spawned.deny ?? 'no agent id'
    const full = /limit|too many|maximum/i.test(why)
    return record($, {
      deny: full
        ? `Sentinel couldn't start a member agent for ${st.id}: as many agents run as the session allows (${why}). Carry on with ${r.active}, and brief ${st.id} again once Sentinel says a member is in.`
        : `Sentinel couldn't start a member agent for ${st.id}: ${why}`,
    }, { kind: 'plan', label, denied: true })
  }
  await change($, x => startMember(x, st.id, { agent, name: wt.name, repo: { top: wt.top, prefix: wt.prefix }, ...(how ? { how } : {}) }, now(), Date.now()))
  await markStart($)
  return record($, { result: `Started a member agent for ${st.id}${how ? ` (${how})` : ''} in .claude/worktrees/${wt.name}/. Its answer comes back when it stops. Carry on with ${r.active}.` }, { kind: 'plan', label })
}

// Where a state's work happens in git. A project folder that is a repository, as most are, is the repository: git isn't
// asked, and a checkout is of the whole project. A folder that holds repositories but isn't one checks out the one
// repository the state's files sit in, at its own path inside the worktree folder (outer/prefix), so the project's paths
// lead to the files there as they do in the project.
type Repo = { top: string; prefix: string }
type Checkout = Repo & { name: string; outer: string; inner: string }
const rootOf = async ($: $) => (await $.session.root()).replace(/\\/g, '/').replace(/\/+$/, '')
const checkoutAt = (root: string, repo: Repo, name: string): Checkout => {
  const outer = `${root}/.claude/worktrees/${name}`
  return { ...repo, name, outer, inner: repo.prefix ? `${outer}/${repo.prefix}` : outer }
}
// A yes is kept for the session; a .git there answers without running git. A no is asked again, as the folder can
// become a repository mid-session (git init).
const repoRoots = new Map<string, Promise<boolean>>()
function rootIsRepo($: $, root: string): Promise<boolean> {
  let known = repoRoots.get(root)
  if (!known) {
    known = (async () => (await $.fs.exists(`${root}/.git`).catch(() => false)) || git($, root, ['rev-parse', '--show-toplevel']).then(() => true, () => false))()
    repoRoots.set(root, known)
    void known.then(yes => yes || repoRoots.delete(root))
  }
  return known
}
async function repoFor($: $, st: StateDef): Promise<Repo | { why: string }> {
  const root = await rootOf($)
  if (await rootIsRepo($, root)) return { top: root, prefix: '' }
  const tops: (string | undefined)[] = []
  for (const g of st.files) tops.push(await topOf($, root, globFolder(g)))
  return repoOf(root, st, tops)
}
// The repository a project folder sits in: git asked in the folder, or the nearest one above it that git answers in, as a
// folder that doesn't exist yet fails too.
async function topOf($: $, root: string, dir: string): Promise<string | undefined> {
  for (; dir; dir = dir.includes('/') ? dir.slice(0, dir.lastIndexOf('/')) : '') {
    const top = await git($, `${root}/${dir}`, ['rev-parse', '--show-toplevel']).then(s => s.trim() || undefined, () => undefined)
    if (top) return top
  }
  return undefined
}
// What is uncommitted, for the overseer. At a project folder that holds repositories but isn't one, git there has
// nothing to say, so each repository the plan's files sit in gives its own, under its folder.
async function uncommitted($: $, states: StateDef[]): Promise<string> {
  const root = await rootOf($)
  const stat = (dir: string) => git($, dir, ['diff', '--stat', 'HEAD']).catch(() => '')
  if (await rootIsRepo($, root)) return stat(root)
  const folders = [...new Set(states.flatMap(s => s.files).map(globFolder))]
  const tops = new Set((await Promise.all(folders.map(d => topOf($, root, d)))).flatMap(t => (t ? [t] : [])))
  const name = (t: string) => (t.toLowerCase().startsWith(`${root.toLowerCase()}/`) ? t.slice(root.length + 1) : t)
  const each = await Promise.all([...tops].sort().map(async t => {
    const s = (await stat(t)).trimEnd()
    return s ? `${name(t)}:\n${s}` : ''
  }))
  return each.filter(Boolean).join('\n\n')
}
// With parallel states on at a project folder that isn't a repository: the states that can't get a member, and why.
async function memberless($: $, states: StateDef[], start?: string): Promise<string | undefined> {
  if (await rootIsRepo($, await rootOf($))) return undefined
  const out: string[] = []
  for (const st of states) {
    if (st.id === start || waitOf(st) || st.evidence) continue
    const repo = await repoFor($, st)
    if ('why' in repo) out.push(`${st.id} (${repo.why})`)
  }
  return out.length ? `${TAG} The project folder isn't a git repository, so each member works in one repository, and all of its state's files must sit in it. These states can't get a member and run in the main conversation: ${out.join('; ')}.` : undefined
}

// A sub-repository's checkout has no node_modules above it, so Node and npx would find no installed packages. The
// repository's own is linked into the outer folder, outside git's worktree, so git never stages it or walks into it.
// ponytail: links the repository's top node_modules only; a workspace's nested ones would need their own links.
const LINK = 'require("fs").symlinkSync(process.argv[1], process.argv[2], "junction")'
// The link goes first, without following it, then the folders the checkout leaves empty. rmdir refuses a folder that
// still holds anything, so nothing behind the link can go.
const UNLINK = 'const fs = require("fs"), path = require("path"), [dir, prefix] = process.argv.slice(1), link = path.join(dir, "node_modules"); try { if (fs.lstatSync(link).isSymbolicLink()) fs.unlinkSync(link) } catch {} for (let d = path.dirname(path.join(dir, prefix)); d.length >= path.resolve(dir).length; d = path.dirname(d)) fs.rmdirSync(d)'
async function linkPackages($: $, c: Checkout) {
  if (!c.prefix || !(await $.fs.exists(`${c.top}/node_modules`).catch(() => false))) return
  await $.process.run(['node', '-e', LINK, `${c.top}/node_modules`, `${c.outer}/node_modules`], { timeoutMs: 10_000 }).catch(() => undefined)
}
// A checkout goes: git removes it from its repository, then the link to the packages and the folders left empty go.
// Nothing here deletes recursively, and the link is never inside the checkout: git worktree remove --force deletes
// through a junction it finds there.
async function dropCheckout($: $, c: Checkout) {
  if (!c.prefix) return void (await $.process.run(['git', 'worktree', 'remove', '--force', c.outer], { cwd: c.top }).catch(() => undefined))
  await $.process.run(['git', 'worktree', 'remove', '--force', c.inner], { cwd: c.top }).catch(() => undefined)
  await $.process.run(['node', '-e', UNLINK, c.outer, c.prefix], { timeoutMs: 10_000 }).catch(() => undefined)
}

// The state's repository as it is now, untracked files included, checked out under .claude/worktrees/.
async function worktree($: $, id: string, repo: Repo): Promise<Checkout | { deny: string }> {
  const root = await rootOf($)
  const c = checkoutAt(root, repo, `sentinel-${id}-${Date.now().toString(36)}`)
  try {
    const commit = await snapTree($, repo.top, `${root}/.sentinel`, c.name, `Sentinel: the project when ${id} became ready`)
    await git($, repo.top, ['worktree', 'add', '--detach', c.inner, commit])
    await linkPackages($, c)
    return c
  } catch (err) {
    return { deny: err instanceof Error ? err.message : String(err) }
  }
}

// A repository as it is now, untracked files included, as a commit object on no branch. It is made through a separate
// index, <dir>/<name>.index in the project's .sentinel folder, so HEAD, the branches and the user's index stay as they are.
// ponytail: a fresh index hashes every file, and each member leaves its index file in .sentinel/; seed it from the real index if big repos get slow.
async function snapTree($: $, top: string, dir: string, name: string, message: string): Promise<string> {
  const indexFile = `${dir}/${name}.index`
  const index = { GIT_INDEX_FILE: indexFile }
  const who = { GIT_AUTHOR_NAME: 'Sentinel', GIT_AUTHOR_EMAIL: 'sentinel@localhost', GIT_COMMITTER_NAME: 'Sentinel', GIT_COMMITTER_EMAIL: 'sentinel@localhost' }
  try {
    await git($, top, ['read-tree', 'HEAD'], { env: index })
    // Members' worktrees stay out of the snapshot. git 2.52 exits 1 on an exclude that names a path .gitignore ignores once
    // that path exists, and git add leaves an ignored folder out anyway, so the exclude goes only where git doesn't ignore it.
    const ignored = (await $.process.run(['git', 'check-ignore', '-q', '.claude/worktrees/'], { cwd: top, timeoutMs: 120_000, env: index }).catch(() => undefined))?.exitCode === 0
    await git($, top, ['add', '-A', '--', '.', ...(ignored ? [] : [':(exclude).claude/worktrees'])], { env: index })
    const tree = (await git($, top, ['write-tree'], { env: index })).trim()
    return (await git($, top, ['commit-tree', tree, '-p', 'HEAD', '-m', message], { env: who })).trim()
  } finally {
    await rm($, indexFile).catch(() => undefined)
  }
}

// fails-without-change: the state's repository as the active state's visit begins, before its first edit, for the rerun
// at advance. A snapshot that fails is said once in the log, and that visit gets no rerun. One at a time: helpers' first
// edits can come together, and every snapshot goes through one index file.
// A call that wants none goes on at once: waiting behind the queue would put its writes after what reads them.
let snapping: Promise<void> = Promise.resolve()
async function snapStart($: $): Promise<void> {
  if (!snapWanted(await read($, run))) return
  const go = snapping.then(() => snapNow($))
  snapping = go.catch(() => undefined)
  return go
}
async function snapNow($: $): Promise<void> {
  // read gives this call's copy of the run, which a snapshot another call took since doesn't reach. update sees it.
  let r = emptyRun()
  await update($, run, x => ((r = x), x))
  if (!snapWanted(r)) return
  const root = await rootOf($)
  const repo = await repoFor($, stateOf(r)!)
  const sha = 'why' in repo ? new Error(repo.why)
    : await snapTree($, repo.top, `${root}/.sentinel`, 'snap', `Sentinel: the project when ${r.active} started`).catch((err: unknown) => new Error(err instanceof Error ? err.message : String(err)))
  await change($, x => snapTaken(x, r, sha, now()))
}

// fails-without-change: the state's check again, in a scratch worktree at the visit's snapshot with the visit's test
// changes copied in and its code changes left out. A fail there may only mean the copy lacks what git doesn't track,
// such as installed packages, so the check runs once more with the code changes copied in too: if it fails then as
// well, the copy can't run it and the rerun is skipped. The worktree goes once the checks have run.
// ponytail: files are copied as text; a binary fixture in a test folder would need git to carry it.
async function rerun($: $, check: string, id: string, w: { sha: string; tests: string[]; code: string[] }, signal?: AbortSignal): Promise<Without> {
  const root = await rootOf($)
  const st = stateOf(await read($, run), id)
  const repo = st ? await repoFor($, st) : { why: `${id} is not one of the states` }
  if ('why' in repo) return { skipped: `Sentinel couldn't make the copy: ${repo.why}` }
  // The check runs in the outer folder, as it does in the project; git runs in the repository's checkout.
  const c = checkoutAt(root, repo, `sentinel-wo-${id}-${Date.now().toString(36)}`)
  const path = c.outer
  const inRepo = (f: string) => (c.prefix && f.toLowerCase().startsWith(`${c.prefix.toLowerCase()}/`) ? f.slice(c.prefix.length + 1) : f)
  // Only the repository's own files go into its copy. A fix to a done state's files in another repository has no place
  // there, and a folder written for it would keep the copy's folder from being removed.
  const ours = (fs: string[]) => (c.prefix ? fs.filter(f => inRepo(f) !== f) : fs)
  w = { ...w, tests: ours(w.tests), code: ours(w.code) }
  if (!w.tests.length || !w.code.length) return { skipped: `no ${w.tests.length ? 'code' : 'test'} files changed in ${c.prefix}` }
  // The project's version of each file goes into the copy; a file deleted in the project goes from the copy too.
  const copy = async (files: string[]) => {
    for (const f of files) {
      if (await $.fs.exists(`${root}/${f}`)) await $.fs.write(`${path}/${f}`, String(await $.fs.read(`${root}/${f}`)))
      else await git($, c.inner, ['rm', '-q', '--ignore-unmatch', '--', inRepo(f)])
    }
  }
  const inCopy = async () => {
    const ran = await runCheck($, check, { dir: path, signal })
    return 'deny' in ran ? `Sentinel couldn't run the check there: ${ran.deny}` : ran.ended ? ran.pass : "the check didn't finish there"
  }
  try {
    await git($, c.top, ['worktree', 'add', '--detach', c.inner, w.sha])
    await linkPackages($, c)
    await copy(w.tests)
    const without = await inCopy()
    if (without !== false) return typeof without === 'string' ? { skipped: without } : { pass: true, tests: w.tests, code: w.code }
    await copy(w.code)
    const withIt = await inCopy()
    if (withIt !== true) return { skipped: typeof withIt === 'string' ? withIt : "the check fails in the copy even with the change, so the copy can't run it (it may need files git doesn't track, such as installed packages)" }
    return { pass: false, tests: w.tests, code: w.code }
  } catch (err) {
    return { skipped: `Sentinel couldn't make the copy: ${err instanceof Error ? err.message : String(err)}` }
  } finally {
    await dropCheckout($, c)
  }
}

// git in `cwd`. A non-zero exit throws with what git said.
async function git($: $, cwd: string, args: string[], init: { env?: Record<string, string>; stdin?: string } = {}): Promise<string> {
  const ran = await $.process.run(['git', ...args], { cwd, timeoutMs: 120_000, ...init })
  if (ran.exitCode !== 0) throw new Error(`git ${args[0]}: ${(ran.stderr || ran.stdout).trim()}`)
  return ran.stdout
}

// A member stopped: its state's check runs in its worktree, and a failure goes back to it, at most RETRIES times.
// A pass brings the state's files back as one staged diff, applied to the project with git apply. Nothing is committed.
// ended: the helper whose turn just ended, which the agent list may still show as working. overdue: the member's
// background work ran past HOLD_MS, so Sentinel no longer waits for it.
async function handBack($: $, id: string, answer: string, ended?: string, overdue = false) {
  const r = await read($, run)
  const m = r.running?.[id]
  const st = stateOf(r, id)
  if (!m || !st) return
  // Helpers the member started still work, or its background shells and monitors still run: its answer waits with the
  // member until the last helper is in, or until the member stops again once its background work wakes it. Background
  // work holds it for HOLD_MS at most; then the work is checked and brought back. The member's list stays until its
  // next stop, since a helper coming in or the timer reads it again.
  const all = await agents($)
  const bg = [...bgBy].filter(([, a]) => a === m.agent || parentsOf(all, a).includes(m.agent)).map(([t]) => t)
  const flying = (inFlight.get(m.agent)?.tasks ?? []).filter(t => bg.includes(t.id))
  const held = overdue ? [] : holding(flying, await clockMs($))
  if (held.length || all.some(a => a.id !== ended && working(a) && parentsOf(all, a.id).includes(m.agent))) {
    await change($, x => (x.running?.[id]?.agent === m.agent ? { ...x, running: { ...x.running, [id]: { ...x.running[id]!, answer } } } : x))
    if (held.length) {
      $.clock.after(heldTill(held, await clockMs($)), () => void (async () => {
        const kept = (await read($, run)).running?.[id]
        if (kept?.agent !== m.agent || kept.answer === undefined) return
        // Woken by its work and busy again: its next stop brings it back.
        if ((await agents($)).find(a => a.id === m.agent)?.status === 'running') return
        await handBack($, id, kept.answer, undefined, true)
      })().catch(() => undefined))
    }
    return
  }
  // One bring-back at a time: the timer and the member's next stop can both get here.
  if (bringing.has(id)) return
  bringing.add(id)
  try {
    // A loop back can let the member go while its check runs. Its work then stays in its worktree.
    const mine = async () => (await read($, run)).running?.[id]?.agent === m.agent
    const root = await rootOf($)
    // The check runs in the outer folder, as in the project; git runs in the repository's checkout, and the work goes
    // to that repository, the one named at the brief. Its file names gain the repository's folder again on the way back.
    const repo = m.repo ?? (await repoFor($, st))
    const c = checkoutAt(root, 'why' in repo ? { top: root, prefix: '' } : repo, m.name)
    const path = c.outer
    const inRepo = (g: string) => (c.prefix && g.toLowerCase().startsWith(`${c.prefix.toLowerCase()}/`) ? g.slice(c.prefix.length + 1) : g)
    const inProject = (f: string) => (c.prefix ? `${c.prefix}/${f}` : f)
    // Work the member or its helpers left running stops here, or its worktree changes under the check and goes from under it.
    for (const t of bg) {
      await $.tool.call({ tool: 'TaskStop', task_id: t }).catch(() => undefined)
      bgBy.delete(t)
    }
    // What would come back now. Everything is staged, since git add refuses a glob that matches no file; the diff takes
    // the state's files.
    const specs = st.files.map(g => `:(glob,icase)${inRepo(g)}`)
    const stage = async () => {
      await git($, c.inner, ['add', '-A'])
      return specs.length ? git($, c.inner, ['diff', '--cached', '--binary', 'HEAD', '--', ...specs]) : ''
    }
    // The files that come back are the files that passed: a change during the check means it runs again.
    let checked: string | undefined
    // ponytail: fails-without-change doesn't rerun a member's check yet. Its worktree's base is the snapshot to start from.
    for (let n = 1; st.check; n++) {
      const before = checked ?? (await stage().catch(() => undefined))
      const ran = await runCheck($, st.check, { dir: path })
      if (!(await mine())) return
      if ('deny' in ran || !ran.pass) {
        const why = 'deny' in ran ? `Sentinel couldn't run it: ${ran.deny}` : failSig(ran.text).sigText
        let retry: number | undefined
        await change($, x => {
          const out = memberFail(x, id, now(), Date.now())
          retry = out.retry
          return out.run
        })
        if (retry) {
          const tail = 'deny' in ran ? '' : `\n\n${tailOf(ran.text)}`
          const sent = await $.session.send({ to: { agentId: m.agent }, text: `${TAG} \`${st.check}\` fails in your worktree: ${why}${tail}\n\nFix it, then stop again. Retry ${retry} of ${RETRIES}.` })
            .then(x => x.isDelivered, () => false)
          if (sent) return
          await change($, x => memberOff(x, id, 'its agent could not be reached', now(), Date.now()))
          nudge($, `${TAG} The member for ${id} has \`${st.check}\` failing (${why}), and Sentinel couldn't reach it to retry. Sentinel took ${id} off it, and its worktree stays at .claude/worktrees/${m.name}/. Brief ${id} again, or take it on yourself when it comes up.` )
        } else {
          nudge($, `${TAG} The member for ${id} stopped ${RETRIES + 1} times with \`${st.check}\` failing: ${why}. Sentinel took ${id} off it, and its worktree stays at .claude/worktrees/${m.name}/ for a look. Brief ${id} again with what to change, or take it on yourself when it comes up.` )
        }
        return
      }
      checked = await stage().catch(() => undefined)
      if (checked === before) break
      if (n === CHECK_RUNS) {
        await change($, x => (x.running?.[id]?.agent === m.agent ? memberOff(x, id, 'its files kept changing', now(), Date.now()) : x))
        nudge($, `${TAG} The member for ${id} passed \`${st.check}\`, but ${id}'s files changed each time it ran, ${CHECK_RUNS} runs in all. Something still writes to them, or the check itself does. Nothing came back: Sentinel took ${id} off it, and its worktree stays at .claude/worktrees/${m.name}/. Brief ${id} again, or take it on yourself when it comes up.` )
        return
      }
    }
    // Only the state's files come back. What else the member changed stays in its worktree, which is kept for a look.
    let files: string[] = []
    let left: string[] = []
    try {
      const patch = checked ?? (await stage())
      left = (await git($, c.inner, ['diff', '--cached', '--name-only', 'HEAD'])).split('\n').map(f => f.trim()).filter(Boolean).map(inProject)
      if (specs.length) {
        if (!(await mine())) return
        if (patch.trim()) {
          // From here the project may hold the member's work.
          await change($, touched)
          await git($, c.top, ['apply', '--binary', '-'], { stdin: patch })
        }
        files = [...patch.matchAll(/^diff --git a\/(.+?) b\//gm)].map(x => inProject(x[1]!))
      }
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err)
      await change($, x => (x.running?.[id]?.agent === m.agent ? memberOff(x, id, 'its work did not apply', now(), Date.now()) : x))
      nudge($, `${TAG} The member for ${id} passed its check, but its work did not apply to the project: ${why}. Sentinel took ${id} off it, and its worktree stays at .claude/worktrees/${m.name}/. Brief ${id} again, or take it on yourself when it comes up.` )
      return
    }
    // A loop back can still let the member go while git apply runs. Its work is in the project then, on a reopened state.
    let landed: Run = r
    let late = false
    await change($, x => {
      late = x.running?.[id]?.agent !== m.agent
      // Either way the member's work is in the project now.
      return (landed = touched(late ? x : memberIn(x, id, answer, now(), Date.now(), files)))
    })
    left = left.filter(f => !files.includes(f))
    // Its work is in the project now, so the state's parts are proved as they stand.
    if (!late) await markPass($, [id])
    if (!left.length) await dropCheckout($, c)
    // A sub-repository's checkout has a link to its packages beside it. The link goes before the folder, so nothing
    // deletes through it.
    const drop = c.prefix
      ? `remove its checkout with \`git -C ${c.top} worktree remove --force ${c.inner}\`, take the link to ${c.prefix}'s packages off with \`node -e "require('fs').unlinkSync(process.argv[1])" ${c.outer}/node_modules\`, then remove the empty folder ${c.outer}. Never move that link inside a checkout: git worktree remove --force deletes through it.`
      : `remove the worktree with \`git worktree remove --force .claude/worktrees/${m.name}\`.`
    const kept = left.length
      ? `It also changed files outside ${id}'s list, which stay in its worktree at .claude/worktrees/${m.name}/: ${left.slice(0, 20).join(', ')}${left.length > 20 ? ` and ${left.length - 20} more` : ''}. Bring over what the plan needs (amend first), then ${drop}`
      : undefined
    void after($)
    if (late) {
      if (files.length || kept) nudge($, [files.length ? `${TAG} ${id} was reopened while Sentinel brought back its member's work, and that work reached the project anyway: ${files.join(', ')}. Look at those files before you build on them.` : TAG, kept].filter(Boolean).join(' ') )
      return
    }
    const what = files.length ? `Sentinel applied its changes to the project: ${files.join(', ')}.` : "It changed none of the state's files."
    const beside = (await parallelOn($)) ? besideNote(landed) : undefined
    const long = overdue || flying.length ? `A background run the member started was still going after ${HOLD_MS / 60_000} minutes, so Sentinel stopped it and checked the work without it.` : undefined
    // Told on the next tool result while the main conversation works, since a prompt waits for the turn to end.
    nudge($, [`${TAG} ${id} is in: its member passed${st.check ? ` \`${st.check}\`` : ''} in its worktree. ${what}`, long, kept, beside, 'Continue with the plan.'].filter(Boolean).join('\n') )
  } finally {
    bringing.delete(id)
  }
}

function memberPrompt(r: Run, st: StateDef, c: Checkout, brief: string): string {
  const path = c.outer
  return [
    `You are a member agent of the plan "${r.plan!.title}". You do one state of it: ${st.id} (${st.label}).`,
    `Your brief from the main conversation:\n${brief}`,
    `Work in ${path}. It is a worktree of the project as it was when ${st.id} became ready, apart from the main checkout. Edit files there only, and only these: ${st.files.length ? st.files.join(', ') : 'none, this state edits nothing'}. Sentinel refuses other edits.`,
    c.prefix ? `${st.id}'s files sit in the ${c.prefix} repository, checked out at ${c.inner}. Run git there: ${path} itself isn't a repository. Its node_modules links to the repository's own packages, so leave it alone.` : '',
    st.check ? `${st.id} is done when \`${st.check}\` exits 0, run from ${path}.` : `${st.id} has no check: say what you found.`,
    st.ref ? `Details: ${st.ref}` : '',
    askedLine(st),
    mapHere(r, st),
    toldHere(r, st, false, true),
    memberGap(r, st),
    'Make no commits and leave the branches alone. You may start helper agents; they meet the same limits. When you are done, stop and say what you did. Sentinel checks your work and brings it back to the project.',
  ].filter(Boolean).join('\n\n')
}

// Before any work in a state its check should fail. One that passes already proves nothing about that state. The run
// stops after START_CAP: one still going then tells nothing, so the state starts with no note. The visit's snapshot for
// fails-without-change is taken first.
async function atStart($: $): Promise<string | undefined> {
  await snapStart($)
  await markStart($)
  const gone = await mcpAtStart($)
  const was = await read($, run)
  const check = startCheck(was)
  if (!check) return gone
  // The same command just passed with nothing touched since: the answer is known without a run.
  const ran = knownPass(was, was.calls.at(-1), check) ? { pass: true } : await runCheck($, check, { cap: START_CAP })
  let note: string | undefined
  await change($, r => {
    const out = recordStart(r, check, !('deny' in ran) && ran.pass, now())
    note = out.note
    return out.run
  })
  return [gone, note].filter(Boolean).join('\n\n') || undefined
}

// ---- the MCP servers a project needs ----

// When this session started: its MCP servers connect over its first half minute or so.
let sessionAt = 0
// What isn't ready of the MCP servers named (a plan's, or else the ones needed here now), or undefined when all are. In
// a session under 45 s old a server may still be connecting, so Sentinel looks again every 3 s, for 15 s at most.
async function mcpGate($: $, names?: string[]): Promise<{ why: string; it: string; blocked: string } | undefined> {
  const need = names ?? (await needed($)).map(x => x.name)
  if (!need.length) return undefined
  const clock = () => $.clock.now().catch(() => Date.now())
  const look = async () => mcpStates(need, (await $.tool.list().catch(() => [])).map(t => t.name))
  let states = await look()
  const until = Math.min((await clock()) + 15_000, sessionAt + 45_000)
  while (mcpProblem(states) && (await clock()) < until && (await nap($, 3000))) states = await look()
  const why = mcpProblem(states)
  if (!why) return undefined
  const it = states.filter(s => s.state !== 'connected').length > 1 ? 'them' : 'it'
  return { why, it, blocked: `${why} Connect ${it} with /mcp, then reply here.` }
}

// Once per state visit, while every needed server is there. One gone (a new session picked the plan up) stops the run
// on the user as a blocked escalation does, and the next plan call looks again until it is back.
let mcpFine: string | undefined
async function mcpAtStart($: $): Promise<string | undefined> {
  const r = await read($, run)
  if (!isLive(r) || !r.active) return undefined
  const visit = `${r.startedAt}:${r.active}:${r.tasks?.[r.active]?.visits?.length ?? 0}`
  if (mcpFine === visit) return undefined
  const mcp = await mcpGate($, r.library?.mcps)
  if (!mcp) return void (mcpFine = visit)
  if (blockedOn(r)?.what !== mcp.blocked) {
    const t = now()
    await change($, x => ({
      ...x, quiet: true, escalatedAt: Date.now(), blocked: { what: mcp.blocked, at: Date.now() },
      audit: [...x.audit, { step: x.step, t, state: x.active ?? undefined, kind: 'escalated' as const, text: `Blocked: ${mcp.blocked}` }],
      log: [...x.log, { t, icon: '⚑', tone: 'acc' as const, text: 'Blocked · needs you' }],
    }))
  }
  return `${TAG} ${mcp.why} Sentinel stopped the run until the user connects ${mcp.it} with /mcp. End your turn and tell them; you go on when they reply.`
}

// ---- the system map's marks: where a part stood when its state started, and the proof a passing check left ----

// The project's map, or none when there is no file or it does not read. A file that is there and does not read (a merge
// conflict, say) leaves its reason in mapFault, for the roads that tell the user.
let mapFault: string | undefined
const faultText = () => `The map file .sentinel/system.json is not in use. ${mapFault}`
async function mapNow($: $): Promise<SystemMap | undefined> {
  const text = String(await $.fs.read(`${await $.session.root()}/.sentinel/system.json`).catch(() => ''))
  const parsed = text ? parseSystem(text) : undefined
  mapFault = parsed && !parsed.ok ? parsed.error : undefined
  return parsed?.ok ? parsed.map : undefined
}

// Each of these parts as git sees its files now. A part with no files, or that is not on the map, has no fingerprint.
async function printsOf($: $, map: SystemMap, ids: string[]): Promise<Record<string, Fingerprint>> {
  const root = await $.session.root()
  const inRoot: Git = (args, stdin) => git($, root, args, stdin === undefined ? {} : { stdin })
  const out = await fingerprintMany(ids.map(id => ({ id, globs: map.parts.find(p => p.id === id)?.files })), inRoot, globMatch)
  looked = { ...looked, now: { ...looked.now, ...out } }
  return out
}

// What the System screens know besides the run: the saved proofs, and each part's files as they were last looked at. A
// state's start and pass look at their own parts; lookAll looks at them all, when a session starts and when the System tab
// opens. A shell command that changes a file waits for the next look.
let looked: MapLook = {}
// ponytail: looks at this many parts at most (two git runs each); an index of changed files would be the upgrade.
const LOOK_CAP = 60
async function lookAll($: $): Promise<void> {
  const map = await mapNow($)
  if (!map) {
    looked = {}
    if (mapFault) $.ui.toast(`Sentinel: ${faultText()}`)
    return
  }
  const marks = parseMarks(String(await $.fs.read(`${await $.session.root()}/.sentinel/marks.json`).catch(() => '')))
  const plans = parsePlans(String(await $.fs.read(`${await $.session.root()}/.sentinel/plans.json`).catch(() => '')))
  looked = { marks, now: {}, map, plans }
  const leaves = map.parts.filter(p => p.kind !== 'outside' && p.files?.length && !map.parts.some(q => q.parent === p.id))
  await printsOf($, map, leaves.slice(0, LOOK_CAP).map(p => p.id))
  const facts = await driftFacts($, map)
  // The first-map lists: folders no part reaches (git lists the files, so none without a repo) and endpoint keys nothing names.
  const unmapped = unmappedFolders(map, facts.files, globMatch)
  const leads = envLeads(String(await $.fs.read(`${await $.session.root()}/.env.example`).catch(() => '')), map)
  looked = { ...looked, drift: withoutFine(driftOf(map, facts, globMatch), marks, looked.now ?? {}), unmapped, leads }
  await after($, true)
}

// What git says about the project since the commits the map's parts were drawn at. With no repo there is nothing to ask. A
// commit git does not know comes back null. Files not tracked yet count as added since every commit.
// ponytail: looks back over this many distinct commits at most (one git run each).
const DRIFT_COMMITS = 20
async function driftFacts($: $, map: SystemMap): Promise<DriftFacts> {
  const root = await $.session.root()
  const g = (args: string[]) => git($, root, args)
  if (!(await g(['rev-parse', '--short', 'HEAD']).then(() => true, () => false))) return { git: false, since: {}, files: [] }
  const lines = async (args: string[]) => (await g(args).catch(() => '')).split('\n').map(l => l.trim()).filter(Boolean)
  const [here, fresh, gone] = await Promise.all([lines(['ls-files', '-co', '--exclude-standard']), lines(['ls-files', '-o', '--exclude-standard']), lines(['ls-files', '-d'])])
  const files = [...new Set(here)].filter(f => !gone.includes(f))
  const since: DriftFacts['since'] = {}
  const commits = [...new Set(map.parts.flatMap(p => (p.drawnAt ? [p.drawnAt] : [])))].slice(0, DRIFT_COMMITS)
  await Promise.all(commits.map(async c => {
    since[c] = await g(['diff', '--name-status', '-M', c]).then(out => [...parseDiff(out), ...fresh.map((path): Change => ({ how: 'A', path }))], () => null)
  }))
  return { git: true, since, files }
}
// git diff --name-status lines: M, A and D then the path; R and a score, the old path, then the new one. Copies and type changes read as the new file.
function parseDiff(out: string): Change[] {
  return out.split('\n').flatMap((l): Change[] => {
    const [code, a, b] = l.split('\t')
    if (!code || !a) return []
    if (code[0] === 'R' && b) return [{ how: 'R', was: a, path: b }]
    if (code[0] === 'A' || code[0] === 'C') return [{ how: 'A', path: b ?? a }]
    if (code[0] === 'D') return [{ how: 'D', path: a }]
    return [{ how: 'M', path: a }]
  })
}

// The user says the marks on a part, or on every part in an area, are fine: each is kept as its files are now, and comes
// back when they change. The proof marks are not touched.
async function fineNow($: $, id: string): Promise<string> {
  const map = await mapNow($)
  const part = id ? map?.parts.find(p => p.id === id) : undefined
  if (!id) return 'Say which part: /sentinel fine <part>.'
  if (!map || !part) return `"${id}" is not a part of the map.`
  // The first command of a session can come before the session's look at git has finished.
  if (!looked.drift) await lookAll($)
  const marked = partsInside(map, id).filter(x => looked.drift?.parts[x])
  if (!marked.length) return `${part.name} has no mark to clear.`
  const prints = await printsOf($, map, marked)
  await remark($, async marks => {
    const out = { ...marks }
    for (const x of marked) {
      const fp = prints[x]
      if (fp && 'hash' in fp) out[x] = { ...out[x], fine: fp.hash }
    }
    return out
  })
  await lookAll($)
  return `Marked ${part.name} as fine. The mark comes back if its files change again.`
}

// The user asks for a part or an area to be reread. Claude hears which files, what Sentinel saw change, and what to send back.
// The question that ends it is Sentinel's own, asked when Claude sends the drawing.
async function askRedraw($: $, id: string): Promise<string> {
  const map = await mapNow($)
  const part = id ? map?.parts.find(p => p.id === id) : undefined
  if (!id) return 'Say which part: /sentinel redraw <part>.'
  if (!map || !part) return `"${id}" is not a part of the map.`
  const inside = partsInside(map, id).map(x => map.parts.find(p => p.id === x)!)
  const files = inside.filter(p => p.files?.length).map(p => `${p.id} (${p.files!.join(', ')})`)
  const seen = inside.filter(p => looked.drift?.why[p.id]).map(p => `${p.id}: ${looked.drift!.why[p.id]}`)
  later($, `${TAG} The user asks you to redraw ${part.name} (${id}). ${files.length ? `Reread its files: ${files.join('; ')}.` : 'It holds no files of its own, so reread the parts inside it.'}${seen.length ? ` Sentinel saw: ${seen.join(' ')}` : ''} `
    + `Then call ${TOOL} with {"action": "map", "redraw": ["${id}"]} and "system" holding the parts you changed or added, in the same shape as when you draft a plan. Leave "system" out if the drawing is still right. `
    + `To take a part off, add "drop" with "reason". The user answers a question in the dialog when you send it, so don't ask it yourself.`)
  return `Asked Claude to redraw ${part.name}.`
}

// The parts a draft names that drifted, with the reason for each, for Claude to reread and redraw. Nothing when the plan names
// none, or none of them drifted, or the user said they were fine.
async function driftNote($: $, r: Run): Promise<string | undefined> {
  const top = r.draft ?? r
  const named = new Set((top.plan?.states ?? []).flatMap(s => s.parts ?? []))
  const map = named.size ? (top.drawing?.map ?? (await mapNow($))) : undefined
  if (!map) return undefined
  const marks = parseMarks(String(await $.fs.read(`${await $.session.root()}/.sentinel/marks.json`).catch(() => '')))
  const raw = driftOf(map, await driftFacts($, map), globMatch)
  const asked = Object.keys(raw.parts).filter(id => named.has(id))
  const d = withoutFine(raw, marks, await printsOf($, map, asked.filter(id => marks[id]?.fine)))
  const ids = asked.filter(id => d.parts[id])
  if (!ids.length) return undefined
  const list = ids.slice(0, 6).map(id => `${id} (${d.why[id]})`).join('; ') + (ids.length > 6 ? `; and ${ids.length - 6} more` : '')
  return `${TAG} These parts the plan names changed since the map was drawn: ${list} Reread their files and redraw them before you rely on the drawing: in "system" of define or revise while you draft, with the map action once the plan runs.`
}

// A plan ended: one line in plans.json, kept out of git. Each write reads the file first, so lines from other sessions stay.
let logging: Promise<unknown> = Promise.resolve()
function logPlan($: $, r: Run): Promise<unknown> {
  const title = r.plan?.title
  if (!title) return Promise.resolve()
  const parts = [...new Set((r.plan?.states ?? []).flatMap(s => s.parts ?? []))]
  return (logging = logging.then(async () => {
    const file = `${await $.session.root()}/.sentinel/plans.json`
    const lines = withPlan(parsePlans(String(await $.fs.read(file).catch(() => ''))), { title, at: new Date().toISOString(), ended: r.closed ? 'closed' : 'complete', parts })
    await $.fs.write(file, JSON.stringify(lines))
    looked = { ...looked, plans: lines }
    await after($, true)
  }).catch(() => undefined))
}

// One change to marks.json at a time. Each reads the file first, so calls that overlap keep each other's, and marks
// from earlier plans stay. With no map, or one that will not read, nothing is written and nothing is said.
let marking: Promise<unknown> = Promise.resolve()
function remark($: $, change: (marks: Marks, map: SystemMap) => Promise<Marks>): Promise<unknown> {
  return (marking = marking.then(async () => {
    const map = await mapNow($)
    if (!map) return
    const file = `${await $.session.root()}/.sentinel/marks.json`
    const before = parseMarks(String(await $.fs.read(file).catch(() => '')))
    const after = await change(before, map)
    looked = { ...looked, marks: after }
    if (JSON.stringify(after) !== JSON.stringify(before)) await $.fs.write(file, JSON.stringify(after))
  }).catch(() => undefined))
}

// A state starts, in the main conversation or in a member: each part it builds gets its baseline, once per visit.
async function markStart($: $): Promise<void> {
  const r = await read($, run)
  const visits: [StateDef | undefined, string][] = Object.entries(r.running ?? {}).map(([id, m]) => [stateOf(r, id), `${id}@${m.since}`])
  if (isUnfinished(r)) visits.push([stateOf(r), `${r.active}@${r.enteredAt}`])
  if (!visits.some(([st]) => st?.parts?.length)) return
  await remark($, async (marks, map) => {
    let out = marks
    for (const [st, since] of visits) {
      const todo = (st?.parts ?? []).filter(id => marks[id]?.since !== since)
      if (todo.length) out = withBase(out, todo, await printsOf($, map, todo), since)
    }
    return out
  })
}

// These states were just left, or their checks just passed again: each part they build is looked at as it stands now. A
// check that passed proves the part. A state with no check proves nothing, but its parts are looked at all the same, so
// they read as built and not tested. The plan drew these parts for what the state left, so they are not marked as changed
// since the drawing for the files the state itself wrote.
async function markPass($: $, ids: string[]): Promise<void> {
  const r = await read($, run)
  const states = [...new Set(ids)].flatMap(id => stateOf(r, id) ?? []).filter(s => s.parts?.length)
  if (!states.length) return
  await remark($, async (marks, map) => {
    let out = marks
    for (const s of states) {
      const prints = await printsOf($, map, s.parts!)
      if (s.check) out = withProof(out, s.parts!, prints, { check: s.check, weight: r.library?.weight, at: now(), step: r.step, run: r.startedAt ?? 0 })
      out = withDrawn(out, s.parts!, prints)
    }
    return out
  })
}

// The Bash tool, with its permission check, from the project root (or a member's worktree): the run the model would make.
// The tool reports some non-zero exits as success (test, grep), so the exit code is echoed and read back.
const CHECK = 'Sentinel: run the state check'
// A check runs in the foreground for FG_MS, so a quick one answers the moment it ends. One still going then goes on in
// the background, and Sentinel reads its output file every POLL_MS. One that keeps printing gets WAIT_MS at most; past it
// the run is no result.
const FG_MS = 60_000
const POLL_MS = 10_000
const WAIT_MS = 60 * 60_000
const STOPPED = 'The user stopped this call before it finished. Nothing changed.'
// Whether a quiet check is slow or stuck can't be known for sure, so these limits guess, and a wrong guess costs a
// rerun: a check stopped as stuck never moves the plan. A check is stuck once it has run FIRST_MIN and been silent for
// QUIET_STUCK, or four times its longest quiet stretch in earlier runs of the same command when that is longer. It is
// quiet after QUIET_WARN of silence, or twice that stretch (WARN_FLOOR at least). History only ever gives more time: a
// command that ran from a cache in a second can build for minutes in silence. Output that ends in a prompt and stays
// PROMPT_MS, or four times that stretch, waits on input nobody gives: stuck at once. A check that keeps printing is
// stuck past RUNAWAY times its longest earlier run, FIRST_MIN at least, as tests retrying a dead database do. With no
// earlier run only WAIT_MS holds it. Sentinel never stops the same check twice in a row: the run after a stop goes on
// to its end (WAIT_MS at most), so a check that is only slow costs one stop, and its end teaches how long it takes and
// how quiet it gets.
const QUIET_WARN = 3 * 60_000
const QUIET_STUCK = 5 * 60_000
const FIRST_MIN = 10 * 60_000
const RUNAWAY = 5
const WARN_FLOOR = 60_000
const PROMPT_MS = 20_000
const PROMPT = /(password|passphrase)[^\n]*:\s*$|\(yes\/no[^)]*\)\?\s*$|\[y\/n\]\s*$|press any key[^\n]*$/i
const EXIT = /\[sentinel\] exit \d+/
// A check over LONG_MS gets the model a note on keeping checks to their state's own tests.
const LONG_MS = 60_000
const START_CAP = 60_000
const lastLine = (text: string) => text.trimEnd().split(/\r?\n/).at(-1)?.trim().slice(0, 160) ?? ''

// How each check ran before in this project, by command: its longest quiet stretch and its longest run, in ms, from
// the runs that ended; and stopped, when Sentinel stopped its last run as stuck. Kept in .sentinel/checks.json, so later
// plans start with it.
type Seen = Record<string, { gap?: number; took?: number; stopped?: true }>
const seenFile = async ($: $) => `${await $.session.root()}/.sentinel/checks.json`
const history = async ($: $): Promise<Seen> => $.fs.read(await seenFile($)).then(t => JSON.parse(String(t)) as Seen).catch(() => ({}))
// A run that ended clears the stop. Writes are serialized and capped at MAX_CHECKS so overlapping runs keep each other's.
const MAX_CHECKS = 200
let learning: Promise<unknown> = Promise.resolve()
function learn($: $, check: string, run: { gap: number; took: number } | 'stopped'): Promise<unknown> {
  return (learning = learning.then(async () => {
    const h = await history($)
    const was = h[check]
    delete h[check]
    h[check] = run === 'stopped' ? { ...was, stopped: true } : { gap: Math.max(run.gap, was?.gap ?? 0), took: Math.max(run.took, was?.took ?? 0) }
    const keys = Object.keys(h)
    for (const k of keys.slice(0, Math.max(0, keys.length - MAX_CHECKS))) delete h[k]
    await $.fs.write(await seenFile($), JSON.stringify(h)).catch(() => undefined)
  }).catch(() => undefined))
}

// Why a check still running looks stuck, if it does. silent: since its output last grew; all: since it started.
function stuckWhy(text: string, silent: number, all: number, gap = 0, took = 0): string | undefined {
  if (silent >= Math.max(PROMPT_MS, 4 * gap) && PROMPT.test(text.trimEnd())) return 'it waits on a prompt nobody can answer'
  if (all < FIRST_MIN) return undefined
  if (silent >= Math.max(QUIET_STUCK, 4 * gap)) return `no output for ${span(silent)}${4 * gap > QUIET_STUCK ? `, where before it went quiet for ${span(gap)} at most` : ''}`
  return took && all >= RUNAWAY * took ? `it took ${span(took)} at most before, and it is still going` : undefined
}

const stuckText = (c: string, ran: Ran) =>
  `Sentinel stopped \`${c}\` after ${span(ran.took)}: ${ran.stuck}. Its last output:\n${lastLines(ran.text) || 'none'}\nNothing moved. Find out why it hangs, such as a prompt for input or a server it waits on, and fix the check or the code. If it is only slow, advance again: Sentinel never stops the same check twice in a row, so the next run goes on to its end, up to ${WAIT_MS / 60_000} minutes. Tell the user what you find.`

// One note per check, and none for the last state's: the full suite belongs there.
const slowSaid = new Set<string>()
function slowNote(r: Run, check: string, took: number): string | undefined {
  const last = r.plan?.states.at(-1)?.check
  if (took < LONG_MS || slowSaid.has(check) || (last && sameText(last, check))) return undefined
  slowSaid.add(check)
  return `${TAG} \`${check}\` took ${span(took)}. Sentinel runs each state's check at its advance, so slow checks slow the whole plan. `
    + `Keep each state's check to that state's own tests, changing one with action "amend" (check, reason) while its state is active, and leave the full suite to the last state. `
    + 'A check that prints as it goes, such as with a verbose test flag, lets Sentinel tell a slow check from a stuck one.'
}

// A hook's budget runs on through $.clock.sleep, ten seconds in all, and stands still through any other $ call. So
// Sentinel waits on a process that sleeps: sleep, or ping on Windows, which has none. Where neither runs, the clock
// waits, and the budget runs out after ten seconds of it.
async function nap($: $, ms: number): Promise<boolean> {
  const clock = () => $.clock.now().catch(() => Date.now())
  const win = (await $.env.get('OS').catch(() => undefined)) === 'Windows_NT'
  const t = await clock()
  const argv = win ? ['node', '-e', 'setTimeout(()=>{}, +process.argv[1])', String(ms)] : ['sleep', String(ms / 1000)]
  await $.process.run(argv, { timeoutMs: ms + 30_000 }).catch(() => undefined)
  const left = ms - ((await clock()) - t)
  return left < ms / 2 ? true : $.clock.sleep(left).then(() => true, () => false)
}

// Sentinel's own check runs, whose notices that they ended stay away from the model.
const ownTasks = new Set<string>()

// The active state's check running now, for the status line, the band and the page. gone: it has ended.
async function showing($: $, c: Checking, gone?: true): Promise<void> {
  const same = (x: Checking) => x.at === c.at && x.label === c.label
  await change($, r => {
    const list = r.checking ?? []
    const next = gone ? list.filter(x => !same(x)) : list.some(same) ? list.map(x => (same(x) ? c : x)) : [...list, c]
    return { ...r, checking: next.length ? next : undefined }
  })
}

type Ran = { pass: boolean; text: string; ended: boolean; took: number; late?: true; stuck?: string; lost?: true }
// ended: false for a run cut short, stopped as stuck, stopped at its cap, still going after WAIT_MS (late: no result),
// or back from the tool with no exit line to read (lost). A stuck check of the active state turns the run red until a
// check runs again; a member's or a capped one doesn't.
async function runCheck($: $, check: string, o: { dir?: string; signal?: AbortSignal; cap?: number } = {}): Promise<{ deny: string } | Ran> {
  const quote = (p: string) => p.replace(/\\/g, '/').replace(/'/g, `'\\''`)
  const root = quote(o.dir ?? (await $.session.root()))
  // The engine's clock, which a test can move; the test kit has none unless a test mocks it.
  const clock = () => $.clock.now().catch(() => Date.now())
  const t0 = await clock()
  const ids = (await read($, run)).plan?.states.filter(s => s.check && sameText(s.check, check)).map(s => s.id) ?? []
  let shown: Checking = { label: check, ids, at: t0, ms: 0 }
  if (!o.dir) {
    await change($, r => (r.hung ? { ...r, hung: undefined } : r))
    await showing($, shown)
  }
  try {
    // The subshell keeps the model's shell where it was; the tool may append notes after the echo.
    const ran = await $.tool.call({ tool: 'Bash', command: `(cd '${root}' && {\n${check}\n}); echo "[sentinel] exit $?"`, timeout: Math.min(o.cap ?? FG_MS, FG_MS), description: CHECK })
      .catch((err: unknown) => ({ deny: err instanceof Error ? err.message : String(err) }) as Result)
    if (ran.deny !== undefined) return { deny: ran.deny }
    const task = (ran.result as { backgroundTaskId?: string } | undefined)?.backgroundTaskId
    const file = task ? /written to: (.+?\.output)/.exec(ran.text ?? '')?.[1] : undefined
    const cut = !!(ran.result as { interrupted?: boolean } | undefined)?.interrupted
    if (task) ownTasks.add(task)
    // ponytail: over 4 MiB a file can't be read whole, so its end comes from tail. 20 KB, since the tool saves an answer
    // over 30,000 characters to a file of its own and the exit line would be out of sight again.
    const tail = async (f: string) => (await $.tool.call({ tool: 'Bash', command: `tail -c 20000 '${quote(f)}'`, description: CHECK }).catch(() => undefined))?.text
    // Over 30,000 characters the tool answers with a preview and saves the whole output, exit line and all, to a file.
    const saved = (ran.result as { persistedOutputPath?: string } | undefined)?.persistedOutputPath
    // Without a file to read, the tool's answer is all there is.
    let text = file ? '' : (saved && (await $.fs.read(saved).then(String, () => tail(saved)))) || ran.text || ''
    let stuck: string | undefined
    let capped = false
    let now = await clock()
    // The longest silence, counted from the first read: what the foreground part printed when is not known.
    let gap = 0
    if (file && !cut) {
      const seen = (await history($))[check]
      let heard = now
      let tailed = -Infinity
      for (let first = true; ; first = false) {
        if (!first && !(await nap($, POLL_MS))) break
        now = await clock()
        // A file too big to read whole gets its end read every 30 s at most.
        const out = await $.fs.read(file).then(String, async () => {
          if (now - tailed < 30_000) return undefined
          tailed = now
          return tail(file)
        })
        if (out !== undefined && out !== text) {
          if (!first) gap = Math.max(gap, now - heard)
          heard = now
          text = out
        }
        if (EXIT.test(text) || o.signal?.aborted) break
        if (o.cap && now - t0 >= o.cap) {
          capped = true
          break
        }
        if (!seen?.stopped) stuck = stuckWhy(text, now - heard, now - t0, seen?.gap, seen?.took)
        if (stuck || now - t0 >= WAIT_MS) break
        const quiet = now - heard >= Math.max(seen?.gap === undefined ? QUIET_WARN : WARN_FLOOR, 2 * (seen?.gap ?? 0))
        // The page counts the time itself; the status line and the band hear each minute, and when it turns quiet.
        if (!o.dir && (quiet !== !!shown.quiet || Math.floor((now - t0) / 60_000) !== Math.floor(shown.ms / 60_000))) {
          const { quiet: _, ...rest } = shown
          shown = { ...rest, ms: now - t0, ...(quiet && { quiet: true as const }) }
          await showing($, shown)
        }
      }
    }
    const end = [...text.matchAll(/\[sentinel\] exit (\d+)/g)].at(-1)
    if (end) await learn($, check, { gap, took: now - t0 })
    if (stuck) await learn($, check, 'stopped')
    // A run that was stopped, is stuck, reached its cap or is still going after WAIT_MS stops in the background too.
    if (task && !end) void $.tool.call({ tool: 'TaskStop', task_id: task }).catch(() => undefined)
    if (stuck && !o.dir && !o.cap) {
      const why = `${stuck}. Its last output: ${lastLine(text) || 'none'}`
      await change($, r => (r.active && r.active !== 'done' ? { ...r, hung: { state: r.active, check, step: r.step, text: why } } : r))
    }
    return {
      pass: end?.[1] === '0', ended: !!end, took: now - t0, text: end ? text.slice(0, text.lastIndexOf(end[0]) + end[0].length) : text,
      ...(task && !end && !cut && !stuck && !capped && !o.signal?.aborted && { late: true as const }), ...(stuck && { stuck }),
      ...(!task && !end && !cut && !o.signal?.aborted && { lost: true as const }),
    }
  } finally {
    if (!o.dir) await showing($, shown, true)
  }
}

// Before the plan completes, the done states' checks run again on the project as it is now, LANES at a time, shown on
// the band, the status line and the page. A pass from earlier final checks holds while nothing has changed since.
// Checks side by side can break each other, as test suites sharing a database do, so a failure stops the others and runs
// again alone, and only that run's result stands. If it fails alone the final checks end there; if it passes, the stopped
// checks start over. The engine can't stop a tool call, so a check beside the failure stops once it has gone to the
// background, FG_MS at most. A refused run counts as no result, and so does a late one, which the completion names. One
// cut short, as by Esc, or stopped as stuck stops them: cut names it, stuck says why.
// ponytail: two at a time, since a test suite like go test already spreads over every core.
const LANES = 2

// A record of each final run in .sentinel, which git ignores, so a stop can be traced once the run's output is gone: a
// line when a check starts, so one that never ends still shows, and a line when it ends, with the end of its output.
const LOG_KEEP = 200_000
async function finalLog($: $): Promise<(line: string) => Promise<void>> {
  const file = `${await $.session.root()}/.sentinel/final-checks.log`
  let text = await $.fs.read(file).then(String, () => '')
  let saving = Promise.resolve()
  return line => {
    text = `${text}${new Date().toISOString()}  ${line}\n`.slice(-LOG_KEEP)
    const whole = text
    return (saving = saving.then(() => $.fs.write(file, whole)).catch(() => undefined))
  }
}
function howRan(c: string, ran: { deny: string } | Ran, stopped?: string): string {
  if ('deny' in ran) return `refused  ${c}: ${ran.deny}`
  const how = ran.ended ? (ran.pass ? 'passed' : 'failed') : ran.stuck ? 'stuck' : ran.late ? 'still running' : ran.lost ? 'no exit code' : stopped ?? 'cut short'
  const lines = lastLines(ran.text, ran.ended && ran.pass ? 1 : 20).split(/\r?\n/).map(l => `    ${l}`).join('\n')
  return `${how}  ${span(ran.took)}  ${c}${ran.stuck ? `: ${ran.stuck}` : ''}${lines.trim() ? `\n${lines}` : ''}`
}

async function finalChecks($: $, checks: string[], proofs: Proofs, signal?: AbortSignal): Promise<{ cut?: string; stuck?: string; lost?: true; late: string[] }> {
  const base = await read($, run)
  const ids = (c: string) => base.plan!.states.filter(s => s.check && sameText(s.check, c)).map(s => s.id)
  const queue: string[] = []
  for (const c of checks) {
    if (sweptPass(base, c)) proofs[c] = { pass: true, sigText: '' }
    else queue.push(c)
  }
  const late: string[] = []
  let cut: string | undefined
  let stuck: string | undefined
  let lost: true | undefined
  let over = false
  const show = async (f: (s: NonNullable<Run['sweep']>) => NonNullable<Run['sweep']>) => {
    if (over) return
    await change($, x => (x.sweep ? { ...x, sweep: f(x.sweep) } : x))
  }
  await change($, x => ({ ...x, sweep: { going: [], passed: checks.length - queue.length, failed: 0, total: checks.length } }))
  const log = await finalLog($)
  await log(`final checks: ${queue.length} to run, ${checks.length - queue.length} still hold`)
  // Aborted by a failure, to stop the check beside it. Each round of side-by-side runs has its own.
  let halt = new AbortController()
  let confirmed = false
  const logged = async (c: string, again: boolean) => {
    await log(`start  ${c}`)
    const ran = await runCheck($, c, { signal: signal ? AbortSignal.any([signal, halt.signal]) : halt.signal })
    if (!again && !('deny' in ran) && ran.ended && !ran.pass) halt.abort()
    await log(howRan(c, ran, signal?.aborted ? 'stopped by the user' : halt.signal.aborted ? 'stopped, another check failed' : undefined))
    return ran
  }
  const failing: string[] = []
  // A run counted on the band and in the proofs. A failure stands until its run alone says otherwise.
  const runOne = async (c: string, again: boolean) => {
    const who = ids(c)
    await show(s => ({ ...s, going: [...s.going, ...who] }))
    const ran = await logged(c, again)
    const pass = 'deny' in ran || !ran.ended ? undefined : ran.pass
    await show(s => ({ ...s, going: s.going.filter(g => !who.includes(g)), passed: s.passed + (pass === true ? 1 : 0), failed: s.failed + (again ? (pass === true ? -1 : 0) : pass === false ? 1 : 0) }))
    if ('deny' in ran) return
    if (!ran.ended && halt.signal.aborted && !signal?.aborted) {
      queue.push(c)
      return
    }
    if (!ran.ended) {
      if (ran.late) late.push(c)
      else if (!cut) [cut, stuck, lost] = [c, ran.stuck, ran.lost]
      return
    }
    proofs[c] = { pass: ran.pass, sigText: failSig(ran.text).sigText, tail: lastLines(ran.text) }
    if (ran.pass) await change($, x => ({ ...x, swept: { ...x.swept, [c]: { step: base.step, touches: base.touches ?? 0 } } }))
    else if (again) confirmed = true
    else {
      failing.push(c)
      halt.abort()
    }
  }
  const lane = async () => {
    while (queue.length && !cut && !halt.signal.aborted && !signal?.aborted) await runOne(queue.shift()!, false)
  }
  const alone = async () => {
    // These runs have nothing beside them to stop, and the round's abort must not reach them.
    halt = new AbortController()
    for (const c of failing.splice(0)) {
      // A failure beside another check proves nothing, and it won't be run alone now, so it is left for the next time.
      if (confirmed) delete proofs[c]
      else if (!cut && !signal?.aborted) await runOne(c, true)
    }
  }
  // Each round takes at least its failure off the queue for good, so this ends.
  const rounds = async () => {
    while (queue.length && !cut && !confirmed && !signal?.aborted) {
      await Promise.all(Array.from({ length: Math.min(LANES, queue.length) }, lane))
      await alone()
    }
  }
  // Esc ends the wait at once; the runs under way end with it, or stop in the background.
  const stop = new Promise<void>(res => signal?.addEventListener('abort', () => res(), { once: true }))
  try {
    await Promise.race([rounds(), stop])
  } finally {
    over = true
    await change($, x => ({ ...x, sweep: undefined }))
  }
  return { cut, stuck, lost, late }
}

const passed = (ran: Result) =>
  ran.isError !== true && !/^Exit code [1-9]/.test(ran.text ?? '') && !(ran.result as { returnCodeInterpretation?: string } | undefined)?.returnCodeInterpretation
// A run cut short or sent to the background has no result yet, so it counts as a look.
const unfinished = (ran: Result) => {
  const out = ran.result as { interrupted?: boolean; backgroundTaskId?: string } | undefined
  return !!(out?.interrupted || out?.backgroundTaskId)
}
const dirKey = (p: string) => p.replace(/\\/g, '/').replace(/\/$/, '').toLowerCase()

async function signOff($: $, ran: Result): Promise<Result> {
  if (ran.isError || ran.deny !== undefined) return ran
  // The plan as the user approved it, with their edits. A subagent's plan isn't saved as theirs. With none to save the
  // older sources still go, or the next define would inherit them.
  const out = ran.result as { plan?: string | null; isAgent?: boolean; filePath?: string } | undefined
  const approved: Source | undefined = out?.plan && !out.isAgent ? { kind: 'approved', text: out.plan, ...(out.filePath ? { name: out.filePath } : {}), at: now() } : undefined
  // The approved plan may differ from a define kept from before, so the model sends it again.
  await change($, r => ({ ...r, ...freshCount(r, new Date().toISOString()), signedOff: true, review: false, held: undefined, sources: approved ? [approved] : undefined }))
  const note = `${TAG} The user approved this plan. Before editing anything, call ${TOOL} with action "define": the states in order, each with the check command that proves it done and the files it may edit, a plain title, problem and approach for the user's task page, plus the loops you expect. Then work through it without asking about choices that aren't breaking.${await quoteNote($)}`
  return { ...ran, context: [...(ran.context ?? []), note] } as Result
}

// A helper agent's call goes in its lane, outside the ledger and the health window. The lane takes its name from the agent's description.
async function lane($: $, r: Run, id: string, call: { label: string; file?: string }) {
  const name = r.lanes?.find(l => l.id === id)?.name ?? (await agents($)).find(a => a.id === id)?.description ?? ''
  await change($, x => laneCall(x, id, name, call))
}

// Adds the call to the ledger; a recovery note, when the detector raises one, rides on the result.
const record = async ($: $, ran: Result, o: Observed) => attach(attach(ran, await track($, o)), takeHint())

async function track($: $, o: Observed): Promise<string | undefined> {
  let note: string | undefined
  let trapped: Trap | undefined
  const at = await $.clock.now().catch(() => Date.now())
  await change($, r => {
    // Any check run clears one stopped as stuck.
    const out = observe(o.kind === 'check' && r.hung ? { ...r, hung: undefined } : r, o, now(), at)
    note = out.note
    trapped = out.trapped
    return out.run
  })
  if (trapped?.notes === 1) $.ui.toast(`Sentinel: stuck (${trapped.pattern} in ${trapped.state}). Recovery note sent.`)
  // Still stuck at a later note: the overseer looks, once for each stuck mark, and its answer comes on a later result.
  else if (trapped && !Object.values(await read($, overseers)).some(l => l.trap === trapped!.step) && (await startLook($, trapped)) === 'started') {
    note += '\nSentinel has asked its overseer, a read-only agent, to look at whether this is really stuck. Its answer comes on a later tool result.'
  }
  void after($)
  return note
}

function attach(ran: Result, note: string | undefined): Result {
  if (!note) return ran
  if (ran.deny !== undefined) return { deny: `${ran.deny}\n\n${note}` }
  return { ...ran, context: [...(ran.context ?? []), note] } as Result
}

// Never throws: it runs after the response has gone on its way. agent: the subagent's id, absent for the main conversation.
function spent($: $, u: Parameters<typeof addSpend>[1], effort: unknown, agent: string | undefined) {
  void update($, run, r => workflowSpend(addSpend(r, u, effort === undefined ? undefined : String(effort), agent !== undefined, new Date().toISOString()), agent, u))
    .then(() => meter($)).then(() => after($)).catch(() => undefined)
}

// The session's cost and the limits, read after each model response. The reading costs nothing. The price of 1% is learned
// whether a plan runs or not, and all the user's projects share it, as the limit is the account's.
const PRICES = 'usage-prices'
// One at a time, as a reading applied after a newer one would look like the session's cost dropping.
let metering: Promise<unknown> = Promise.resolve()
const meter = ($: $) => (metering = metering.then(() => metered($)).catch(() => undefined))
async function metered($: $) {
  const u = await $.session.usage()
  if (!u.cost) return
  const usd = u.cost.usd
  const at = new Date().toISOString()
  let prices = parsePrices(await $.store.get(PRICES).catch(() => undefined))
  const week = u.rateLimits.find(w => w.kind === WEEKLY)
  if (week) {
    const seen = watch((await read($, watching)) ?? undefined, week.percentUsed, usd, week.resetsAt, at)
    await update($, watching, () => seen.watch)
    if (seen.price) await $.store.set(PRICES, (prices = keptPrices(prices, seen.price)))
  }
  await update($, run, r => addUsage(r, usd, u.rateLimits, perPoint(prices)))
}

// .sentinel/ holds Sentinel's run files, kept out of git, and the project's Library (flows, instructions and switches),
// committed with the code.
const IGNORE = '*\n!flows/\n!flows/*.json\n!instructions/\n!instructions/*.json\n!library.json\n!system.json\n'

let writing: Promise<void> = Promise.resolve()
let ignored = false
// ponytail: what this session last wrote to draft.json, in memory, so a reload mid-session leaves a draft that has since
// locked on disk until the next one. It is only ever offered, so nothing acts on it unasked.
let lastDraft: string | undefined

// Whether the main conversation works now: in a turn with no question of its up, or between turns while background
// work it started runs.
let questionsUp = 0
let backBusy = false
const atWork = () => (turning && questionsUp === 0) || backBusy

// Every change to the run goes through here, so the page, the status line and the task clock always follow it.
async function change($: $, fn: (r: Run) => Run) {
  await update($, run, fn)
  void after($)
}

// Status line, plus the snapshot the browser page polls. This is where the task clock follows its one rule (clocked).
// A write already waiting to start reads the run as it is then, so a second call before it starts adds nothing.
// A big run (run.json over BIG_RUN) writes at most once a second while the main conversation's turn runs, and reads the
// Library's files for the page at most every LIBRARY_MS: a change inside that second waits, and the write then takes the
// run as it is. The page polls once a second, so it shows the same. The write held back goes when the turn ends, as the
// session may end there, and between turns every change writes. Small runs write on every change.
// ponytail: members working between turns write on every change; hold those too if a run with members shows it.
const BIG_RUN = 64 * 1024
const LIBRARY_MS = 5000
let queued = false
let heldWrite: (() => void) | undefined
// A caller that waits for the write (now) gets it at once, a held one included: its call would otherwise wait on the
// timer, and the turn can't end while a call waits.
let rush = false
const wrote = { at: -Infinity, bytes: 0, library: -Infinity }
function after($: $, now = false): Promise<void> {
  if (now) {
    rush = true
    heldWrite?.()
  }
  if (queued) return writing
  queued = true
  writing = writing
    .then(async () => {
      // Only a big run asks the time: the wait for it would put a small run's write after what reads it straight away.
      const big = wrote.bytes > BIG_RUN
      const at = big ? await $.clock.now().catch(() => Date.now()) : 0
      const wait = big && turning && !rush ? wrote.at + 1000 - at : 0
      // A hook that refuses the timer says nothing (its fn never runs), so the write then waits for the turn's end, or
      // for a caller that waits on it, which release it. The catch is for a throw, which would leave queued set, and
      // nothing would write again.
      if (wait > 0) await new Promise<void>(go => ((heldWrite = go), $.clock.after(wait, go))).catch(() => undefined)
      heldWrite = undefined
      queued = false
      rush = false
      const t = at + Math.max(0, wait)
      wrote.at = t
      // The clock's update, every time: it reads the run as it is now, which a call's own read misses once other calls
      // changed it, and it makes the band draw again for what it shows from outside the run, such as an open question.
      await update($, run, x => clocked(x, atWork()))
      const r = await read($, run)
      $.ui.status(statusText(r))
      const kept = keptDraft(r)
      // With the dashboard up, a question shows there even before there is a plan.
      if (!r.plan && !r.draft && !kept && !lastDraft && !serving) return
      const dir = `${await $.session.root()}/.sentinel`
      if (!ignored) await $.fs.write(`${dir}/.gitignore`, IGNORE)
      ignored = true
      // ponytail: reads the Library's files on writes while the dashboard is up, so edits made outside Sentinel show;
      // watch the folders if that shows.
      if (serving && (!big || t - wrote.library >= LIBRARY_MS)) {
        wrote.library = t
        await libraryView($).catch(() => undefined)
      }
      await putState($, dir, snapshot(r, parallelSeen ?? (await parallelOn($))))
      const saved = r.plan ? JSON.stringify({ ...r, sweep: undefined, checking: undefined, savedAt: Date.now() }) : ''
      wrote.bytes = saved.length
      if (saved) await $.fs.write(`${dir}/run.json`, saved)
      const keep = kept ? JSON.stringify(kept) : lastDraft && '{}'
      if (keep && keep !== lastDraft) {
        lastDraft = keep
        await $.fs.write(`${dir}/draft.json`, keep)
      }
    })
    .catch(() => undefined)
  return writing
}

function snapshot(r: Run, parallel: boolean): string {
  // savedAt lets the page tell a live snapshot from one a closed session left behind. The open question and the last
  // answer come from memory. The page sends the draft's key back with Lock. The token never goes in.
  // Of each member, only what the page draws goes out: its kept answer can be long, and this file is written on every call.
  const members = Object.fromEntries(Object.entries(r.running ?? {}).map(([id, m]) => [id, { agent: m.agent, since: m.since }]))
  const flows = (flowsSeen ?? []).map(({ file: _file, ...f }) => ({ ...f, ...(f.scope === 'built-in' ? {} : { file: `${shownDir(f.scope)}/${f.name}.json` }) }))
  const extra = { savedAt: Date.now(), ask: asking, answered, draftKey: draftKey(r), parallel, members, flows, flowSaid, library: librarySeen, draftLibrary: r.draft?.library }
  return `window.__sentinel && window.__sentinel(${JSON.stringify({ ...summarize(r, looked), ...extra })})\n`
}

function statusText(r: Run): string | undefined {
  // The engine puts the plugin's name in front of this line.
  if (r.draft) return 'draft waiting · /sentinel to review it'
  if (!r.plan) return r.signedOff ? 'signed off' : undefined
  if (r.active === 'done') {
    const skipped = Object.keys(r.skipped ?? {}).length
    return `plan ${r.closed ? 'closed' : 'complete'}${skipped ? ` · ${skipped} skipped` : ''}`
  }
  if (r.sweep) return `final checks · ${sweepLine(r.sweep)}`
  const st = stateOf(r)
  const ids = r.plan.states.map(s => s.id)
  const last = r.calls.at(-1)
  const trap = openTrap(r)
  const h = last && last.step > r.enteredAt ? ` · H ${last.H.toFixed(2)} ${healthWord(last.H)}` : ''
  const going = r.checking?.at(-1)
  const tail = r.paused ? ' · paused' : blockedOn(r) ? ' · needs you' : trap ? ` · stuck (${trap.pattern})` : r.hung?.state === r.active ? ' · stuck (a check hung)' : going ? ` · ${checkLine(going)}` : h
  return `${st?.id} ${ids.indexOf(st?.id ?? '') + 1}/${ids.length + 1}${tail}`
}

async function openBrowser($: $): Promise<string> {
  await libraryView($).catch(() => undefined)
  const dir = `${await $.session.root()}/.sentinel`
  await $.fs.write(`${dir}/.gitignore`, IGNORE)
  // The helper gets 3 s to start, since the wait counts against this hook's own time. Without it the page opens as a file.
  const url = await Promise.race([serve($), $.clock.sleep(3000).then(() => undefined)])
  await putState($, dir, snapshot(await read($, run), await parallelOn($)))
  const file = `${dir}/view.html`
  if (!url) await $.fs.write(file, String(await $.fs.read(`${$.plugin.root}/web/view.html`)))
  const target = url ?? file
  // A hooks module has no Node, so no process.platform: Windows says so in OS, and elsewhere xdg-open goes first, as
  // Debian's open is openvt, and macOS has no xdg-open.
  const win = (await $.env.get('OS').catch(() => undefined)) === 'Windows_NT'
  const openers = win ? [['cmd', '/c', 'start', '', url ?? file.replace(/\//g, '\\')]] : [['xdg-open', target], ['open', target]]
  if (!url || !(await toHub($, url))) {
    for (const argv of openers) {
      const ok = await $.process.run(argv, { timeoutMs: 10_000 }).then(x => x.exitCode === 0, () => false)
      if (ok) break
    }
  }
  // The address carries the session's token, and the model reads this reply, so it names no address.
  return url ? 'Opened the dashboard in your browser. You can answer Sentinel there as well.' : `Opened ${file}. Answering from the browser needs Node.js on PATH.`
}

// Hands this session to the hub (web/hub.mjs), which keeps one page with a tab per session. False if it can't, and then the
// session opens its own page. The token goes in the environment, as the model can list command lines.
async function toHub($: $, url: string): Promise<boolean> {
  const [, port = '', token = ''] = /:(\d+)\/\?k=(\w+)$/.exec(url) ?? []
  const name = (await $.session.root()).split(/[\\/]/).filter(Boolean).at(-1) ?? 'project'
  const env = { SENTINEL_TAB_PORT: port, SENTINEL_TAB_TOKEN: token, SENTINEL_TAB_NAME: name }
  return $.process.run(['node', `${$.plugin.root}/web/hub.mjs`, 'open'], { env, timeoutMs: 10_000 }).then(x => x.exitCode === 0, () => false)
}

// ---- answers from the dashboard ----

// The dashboard's helper (web/serve.mjs, plain Node) serves the page and passes on what the user sends from it, one JSON
// line each. It starts on the first /sentinel browser, from a timer so it outlives the dispatch that asked for it, and
// ends with the module.
// ponytail: the token rides in the page's address, so it stays in the browser's history; trade it for an HttpOnly
// cookie if the model reading that history becomes a concern.
let served: Promise<string | undefined> | undefined
let serving = false
// What this session's page reads. state.js stays for the page opened as a file, and any session on the project may write it, so a
// page reading it could show another session's question.
// ponytail: the first session on a project reuses its port's file, and a second session's stays behind when it ends. Both are small and git ignores them.
let ownState: string | undefined
const putState = async ($: $, dir: string, text: string) => {
  await $.fs.write(`${dir}/state.js`, text)
  if (ownState) await $.fs.write(ownState, text)
}
// The question the page shows (its id comes back with the answer), and the last answer with where it was given.
type Question = { question: string; header?: string; multiSelect?: boolean; options: { label: string; description?: string }[] }
let asking: { id: string; questions: Question[]; t: string; state?: string; by?: 'sentinel' } | undefined
// The text of the question Sentinel has open in the dialog, if it has one. The hook below that answers it for the page knows it by this.
let stopOpen: string | undefined
let answered: { q: string; ans: string; by: 'chat' | 'browser'; t: string; state?: string } | undefined
const waiting = new Map<string, (answers: unknown) => void>()
let asks = 0
// The page's other messages are handled one at a time, so a doubled one sees the first one's effect.
let inbox: Promise<unknown> = Promise.resolve()
const draftKey = (r: Run) => (r.draft ? fnv(JSON.stringify(r.draft)) : undefined)
// A hint from the page rides on the next tool result while the model works, or starts a turn once it has stopped.
let hint: string | undefined
let turning = false
const takeHint = () => {
  const h = hint
  hint = undefined
  return h
}
const nudge = ($: $, h: string, hold = turning) => {
  if (hold) hint = hint ? `${hint}\n${h}` : h
  else tell($, h)
}
// Nobody asked for what Sentinel says by itself, so it starts no turn after the user stopped one, or while the plan waits
// on them. It rides on the next tool result, whenever that comes.
let stoppedByUser = false
const holdsNudge = (r: Run) => turning || stoppedByUser || waitingOn(r)
let tick: { cancel: () => void } | undefined

function serve($: $): Promise<string | undefined> {
  return (served ??= new Promise(ready => {
    $.clock.after(0, () => void (async () => {
      try {
        const root = await $.session.root()
        const child = $.process.spawn({
          argv: ['node', `${$.plugin.root}/web/serve.mjs`],
          env: { SENTINEL_PAGE: `${$.plugin.root}/web/view.html`, SENTINEL_STATE: `${root}/.sentinel/state-{port}.js`, SENTINEL_PORT: String(41000 + (parseInt(fnv(root), 16) % 1000)) },
        })
        // The output comes in pieces, and a line may span two.
        let buf = ''
        for await (const { stream, text } of child) {
          if (stream !== 'stdout') continue
          buf += text
          for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
            const m = parse(buf.slice(0, i))
            buf = buf.slice(i + 1)
            if (typeof m?.port === 'number' && /^[0-9a-f]{32}$/.test(String(m.token))) {
              serving = true
              ownState = `${root}/.sentinel/state-${m.port}.js`
              void after($)
              ready(`http://127.0.0.1:${m.port}/?k=${m.token}`)
            } else if (m?.kind === 'ask') waiting.get(String(m.id))?.(m.answers)
            else if (m) inbox = inbox.then(() => fromPage($, m)).catch(() => undefined)
          }
        }
      } catch {
        // No Node on PATH, or the helper failed.
      }
      serving = false
      served = undefined
      ownState = undefined
      ready(undefined)
    })())
  }))
}

function parse(line: string): Record<string, unknown> | undefined {
  try {
    const m: unknown = JSON.parse(line)
    return m && typeof m === 'object' && !Array.isArray(m) ? (m as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

// What the user sent from the page. It must still fit the run as it stands, so a stale or doubled answer (a second tab,
// a second click, a draft revised since the page showed it) is dropped. A prompt waits for the running turn, so it is
// sent without holding up the messages behind it.
async function fromPage($: $, m: Record<string, unknown>) {
  const text = typeof m.text === 'string' ? m.text.trim().slice(0, 2000) : ''
  const r = await read($, run)
  // The page has no other place for what goes wrong with the draft, so it shows in the terminal.
  const toast = (t: string) => void $.ui.toast(`Sentinel: ${t}`)
  if (m.kind === 'lock' && r.draft && m.draft === draftKey(r)) {
    const pl = r.draft.library
    // Lock and go hands-free: what waits for the user goes through. The states' weights go with hands-free itself.
    const free = m.free === true
    const kept = free ? settingRows(r.draft).filter(x => x.kind === 'plan' && x.owed) : []
    for (const row of kept) {
      const why = await answerRow($, row.id, true)
      if (why) return toast(why)
    }
    const out = await lockNow($, Array.isArray(m.picked) ? m.picked.filter((x): x is string => typeof x === 'string') : undefined, free)
    if (!out.startsWith('Locked')) return toast(out)
    if (kept.length) await change($, x => ({ ...x, audit: [...x.audit, ...kept.map(row => ({ step: x.step, t: now(), state: x.active ?? '', kind: 'decided' as const, text: `${row.weight ? `Went ${row.weight} for the whole plan` : `Turned ${row.name} off`} hands-free: ${row.why}` }))] }))
    const why = m.keep === 'project' && pl ? await keepAsProject($, pl) : undefined
    return why ? toast(why) : undefined
  }
  // The plan's copy of the Library, changed from the draft card. Only items that are trusted go on, and what Claude is
  // told comes from the Library as it is now.
  if (m.kind === 'libplan' && r.draft && m.draft === draftKey(r) && WEIGHTS.includes(m.weight as Weight) && Array.isArray(m.on)) {
    const l = await libraryNow($)
    // The experimental switches aren't among the draft's choices: they stay as the plan was drafted.
    const switches = [STATE_SETTINGS, WORKFLOWS]
    const picked = [...l.items, ...l.flows].filter(x => x.trusted && !switches.includes(x.name) && (m.on as unknown[]).includes(x.name)).map(x => x.name)
    const on = [...picked, ...switches.filter(n => r.held?.library?.on.includes(n))]
    const why = await changeDraft($, held => ({ ...held, library: planLibrary({ weight: m.weight as Weight, on, items: l.items, project: l.project, preset: l.preset, personal: l.personal, settings: cardSettings(held.library?.settings, m.weight as Weight, on), pick: held.library?.preset }) }), '')
    return why ? toast(why) : undefined
  }
  // An answer on the draft card's settings. The row comes from the draft as it stands, so a stale page changes nothing.
  if (m.kind === 'setrow' && r.draft && m.draft === draftKey(r) && typeof m.id === 'string') {
    const why = await answerRow($, m.id, m.keep === true)
    return why ? toast(why) : undefined
  }
  // A depth answer ticked or unticked on the draft card. The tick is kept in the draft, so a lock typed later takes it.
  if (m.kind === 'deep' && r.draft && m.draft === draftKey(r) && typeof m.id === 'string') {
    const tick = (d: Depth): Depth => (d.id === m.id ? { ...d, on: m.on === true ? true : undefined } : d)
    return void (await change($, x => (x.held?.depth && draftKey(x) === m.draft ? { ...x, held: { ...x.held, depth: x.held.depth.map(tick) } } : x)))
  }
  if (m.kind === 'wfrow' && r.draft && m.draft === draftKey(r) && typeof m.state === 'string') {
    const why = await answerWorkflow($, m.state, m.keep === true, draftKey(r))
    return why ? toast(why) : undefined
  }
  // The update check's mark, said to be fine from the page. It needs no plan.
  if (m.kind === 'fine' && typeof m.id === 'string') return toast(await fineNow($, m.id))
  if (m.kind === 'redraw' && typeof m.id === 'string') return toast(await askRedraw($, m.id))
  if ((m.kind === 'keepadded' || m.kind === 'dropadded') && r.draft && m.draft === draftKey(r) && typeof m.state === 'string') {
    if (m.kind === 'keepadded') return void (await keepNow($, m.state))
    const out = await takeOut($, m.state)
    return out.startsWith('Took') ? undefined : toast(out)
  }
  if (m.kind === 'draft' && r.draft && text) {
    return tell($, `${TAG} The user checked the draft in the dashboard and asks for changes: ${text}\nCall ${TOOL} with action "revise", then stop for their check.`)
  }
  if (m.kind === 'resume' && r.paused) return void (await resume($))
  // Flows: the draft's flows (dropped when the draft changed since the page showed it), and the saved ones.
  // A change Sentinel made to the Library shows at once, even on a big run.
  const flowReply = (out: { ok: boolean; text: string }) => void ((flowSaid = { at: Date.now(), ...out }), (wrote.library = -Infinity), after($))
  if ((m.kind === 'addflow' || m.kind === 'dropflow') && r.draft && m.draft === draftKey(r)) {
    const out = m.kind === 'addflow'
      ? await addNow($, [m.name, m.at, m.state].filter(x => typeof x === 'string' && x).join(' '))
      : await changeDraft($, held => dropFlow(held, String(m.as)), 'Taken out.')
    if (!/^(Added|Taken)/.test(out)) flowReply({ ok: false, text: out })
    return
  }
  // The Library's switches, weight and trust.
  if (m.kind === 'libon' && typeof m.name === 'string' && isScope(m.scope) && (typeof m.on === 'boolean' || m.on === null)) return flowReply(await switchNow($, m.name, m.on, m.scope))
  if (m.kind === 'libweight' && typeof m.weight === 'string' && isScope(m.scope)) return flowReply(await weightNow($, m.weight, m.scope))
  if (m.kind === 'libtrust' && typeof m.name === 'string') return flowReply(await trustNow($, m.name))
  // A flow or an instruction (saveItem tells them apart by shape).
  if (m.kind === 'saveflow' && isScope(m.scope)) {
    const out = await saveItem($, m.flow, m.scope)
    const was = m.was as { name?: unknown; scope?: unknown } | undefined
    const name = (m.flow as { name?: unknown } | undefined)?.name
    // A rename or a move: the old file goes once the new one is in.
    if (out.ok && typeof was?.name === 'string' && isScope(was.scope) && (was.name !== name || was.scope !== m.scope)) await deleteItem($, was.name, was.scope)
    if (out.ok && m.fromDraft === true) await change($, x => ({ ...x, flowDraft: undefined }))
    return flowReply(out)
  }
  // Presets and the needed MCPs. swap: on an import, a server of the user's in place of one of the preset's, or null to
  // leave it out.
  const swap = m.swap && typeof m.swap === 'object' && !Array.isArray(m.swap)
    ? Object.fromEntries(Object.entries(m.swap).filter((x): x is [string, string | null] => x[1] === null || (typeof x[1] === 'string' && !!x[1].trim()))) : undefined
  if (m.kind === 'presetUse' && typeof m.name === 'string') return flowReply(await usePreset($, m.name))
  if (m.kind === 'presetNone') return flowReply(await noneNow($))
  if (m.kind === 'presetNew' && typeof m.name === 'string') return flowReply(await newPreset($, m.name))
  if (m.kind === 'presetMove' && typeof m.name === 'string') return flowReply(await movePreset($, m.name))
  if (m.kind === 'presetDelete' && typeof m.name === 'string') return flowReply(await deletePreset($, m.name))
  if (m.kind === 'presetImport' && typeof m.name === 'string' && typeof m.content === 'string') return flowReply(await importPreset($, m.name, m.content.slice(0, 200_000), swap))
  if ((m.kind === 'mcpAdd' || m.kind === 'mcpDrop') && typeof m.name === 'string') {
    const where = m.scope === 'preset' ? ' preset' : m.scope === 'personal' ? ' everywhere' : ''
    const text = await mcpCommand($, `${m.kind === 'mcpAdd' ? 'add' : 'drop'} ${m.name}${where}`)
    await libraryView($)
    return flowReply({ ok: true, text })
  }
  if (m.kind === 'mcpCheck') {
    await libraryView($)
    return flowReply({ ok: true, text: await mcpCommand($, '') })
  }
  if (m.kind === 'delflow' && typeof m.name === 'string' && isScope(m.scope)) return flowReply(await deleteItem($,m.name, m.scope))
  if (m.kind === 'flowdiscard' && r.flowDraft) return flowReply({ ok: true, text: await flowCommand($, 'discard') })
  if (m.kind === 'askflow' && text) {
    flowAsk = text
    return tell($, m.item === 'instruction'
      ? `${TAG} The user asks for an instruction from the dashboard: ${text}\nDraft it with ${TOOL} action "flow": name, description, "at" (draft, start, close, final or always), "text", and "files" only for start or close. Then stop: they check it and save it.`
      : `${TAG} The user asks for a flow from the dashboard: ${text}\nDraft it with ${TOOL} action "flow": name, description, states, and "when" only if they want it added to new plans by itself. Then stop: they check it and save it.`)
  }
  if (m.kind === 'flowchg' && r.flowDraft && text) {
    flowAsk = r.flowDraft.asked
    const kind = 'states' in r.flowDraft ? 'flow' : 'instruction'
    return tell($, `${TAG} The user asks for changes to the ${kind} "${r.flowDraft.name}" from the dashboard: ${text}\nSend the whole ${kind} again with ${TOOL} action "flow", then stop.`)
  }
  // Skip from any task's page.
  if (m.kind === 'skip' && isLive(r) && typeof m.state === 'string') return void (await skipNow($, `${m.state} ${text}`))
  const st = stateOf(r)
  if (!isLive(r) || !st || st.id !== m.state) return
  if (m.kind === 'pause') return void (await pause($))
  if (m.kind === 'ahead' && typeof m.on === 'boolean') return void (await setFree($, m.on))
  if (m.kind === 'ready' && blockedOn(r)?.at === m.at) {
    await change($, x => heard(x, Date.now(), false))
    nudge($, `${TAG} The user says this is ready: ${r.blocked!.what} Carry on with ${st.id}.`)
    void after($)
    return
  }
  if (m.kind === 'hint' && text && (openTrap(r) ?? (r.hung?.state === st.id ? r.hung : undefined))?.step === m.trap) {
    await change($, x => heard(x, Date.now(), false))
    nudge($, `${TAG} The user sent a hint from the dashboard about ${st.id}: ${text}`)
    return
  }
  // Only what the state asked and the user hasn't answered: a proposal, or finished work.
  const p = pendingOf(r)
  if (!p || settled(r) || !(m.kind === 'approve' || (m.kind === 'changes' && text))) return
  const what = p.kind === 'before' ? 'proposal' : 'work'
  const said = m.kind === 'approve' ? `Approved the ${what} from the dashboard.` : `Asked for changes to the ${what} from the dashboard: ${text}`
  // Asking for changes is no OK: the request is dropped, so the model proposes again, or its next advance asks again.
  await change($, was => {
    const x = m.kind === 'approve' && m.all === true ? handsFree(was, true, now()) : was
    return {
      ...(m.kind === 'approve' ? { ...heard(x, Date.now(), true), pending: x.pending && { ...x.pending, ok: true } } : { ...x, pending: undefined, auto: 0 }),
      audit: [...x.audit, { step: x.step, t: now(), state: st.id, kind: 'decided' as const, text: said }],
      log: [...x.log, { t: now(), icon: m.kind === 'approve' ? '✓' : '?', tone: m.kind === 'approve' ? ('ok' as const) : ('ask' as const), text: `${st.id} · ${m.kind === 'approve' ? 'approved' : 'changes asked'}` }],
    }
  })
  tell($, m.kind === 'approve'
    ? `${TAG} The user approved your ${what} for ${st.id} from the dashboard. ${p.kind === 'before' ? 'Go ahead with it.' : 'Call advance again.'}${m.all === true ? ` ${HANDS_FREE}` : ''}`
    : `${TAG} The user asks for changes to your ${what} for ${st.id} from the dashboard: ${text}${p.kind === 'before' ? '\nPropose again once you have changed it.' : '\nMake them, then advance again.'}`)
}

// An answer of the main conversation's question counts as the user's word, as a typed prompt does.
// ponytail: any answer counts, even to a question about something else; tie it to the question if that misleads.
async function ask($: $, e: Args<'tool.call'>, next: Next<'tool.call'>, q = ''): Promise<[Result, string]> {
  const main = e.agentId === undefined
  if (main) {
    questionsUp++
    void after($)
  }
  const out = await asked($, e, next, q).finally(() => {
    if (!main) return
    questionsUp--
    void after($)
  })
  const answers = (out[0].result as { answers?: Record<string, unknown> } | undefined)?.answers
  if (e.agentId === undefined && answers && Object.values(answers).some(v => typeof v === 'string' && v.trim())) {
    await userSpoke($, Object.values(answers).filter(v => typeof v === 'string').join('\n'))
  }
  return out
}

// A question from the main conversation shows on the page too while it's up. The first answer counts: the dialog's, or
// the page's, which closes the dialog. Never throws on its own account, since the hook's catch would ask again.
// Returns the result and the ledger's label, which carries the answer.
async function asked($: $, e: Args<'tool.call'>, next: Next<'tool.call'>, q: string, by?: 'sentinel'): Promise<[Result, string]> {
  if (!serving || e.agentId !== undefined) return [await next(e), q]
  const sent = (e as unknown as { questions?: Question[] }).questions ?? []
  const questions = sent.map(x => ({ question: x.question, header: x.header, multiSelect: x.multiSelect, options: (x.options ?? []).map(o => ({ label: o.label, description: o.description })) }))
  const id = String(++asks)
  const state = (await read($, run)).active ?? undefined
  const fromPage = new Promise<Record<string, string>>(ok => waiting.set(id, a => {
    const v = answersOf(a, questions)
    if (v) ok(v)
  }))
  asking = { id, questions, t: now(), state, ...(by ? { by } : {}) }
  void after($)
  const dialog = next(e)
  // Once the page has answered, the dialog closes, and what its call does then doesn't matter.
  dialog.catch(() => undefined)
  try {
    const won = await Promise.race([dialog.then(ran => ({ ran })), fromPage.then(answers => ({ answers }))])
    const by = 'answers' in won ? 'browser' : 'chat'
    const answers = 'answers' in won ? won.answers : (won.ran as { result?: { answers?: Record<string, string> } }).result?.answers
    const said = answers && typeof answers === 'object' ? Object.values(answers).join('; ') : ''
    if (said) answered = { q: questions.length > 1 ? `${questions.length} questions from Claude` : (questions[0]?.question ?? q), ans: said, by, t: now(), state }
    const ran = 'answers' in won ? ({ result: { questions: sent, answers: won.answers } } as Result) : won.ran
    return [ran, said ? `${q} You: ${said}, in the ${by}.` : q]
  } finally {
    waiting.delete(id)
    asking = undefined
    void after($)
  }
}

// A question of Sentinel's own, in the engine's dialog. The reply is read against the two labels: Esc, "Chat about this" and a
// run with no one to ask all reject, and none of them is an answer. The dashboard answers it too (see the hook that
// registers for AskUserQuestion), so the task clock counts the wait as the user's.
async function askIn($: $, ask: StopAsk): Promise<Answer> {
  stopOpen = ask.question
  questionsUp++
  void after($)
  try {
    return readAnswer(ask, String(await $.ui.ask(ask.question, { options: [ask.yes, ask.no], header: 'Your OK' })))
  } catch {
    return { how: 'none' }
  } finally {
    stopOpen = undefined
    questionsUp--
    void after($)
  }
}

// The band's Answer button: the stop's question once more, after Esc. Claude's call ended long ago, so it hears the
// answer in a message, as it does from the dashboard.
async function answerNow($: $) {
  const r = await read($, run)
  const p = pendingOf(r)
  if (!isLive(r) || !p || stopOpen !== undefined || settled(r)) return
  const ask = stopAsk(r, p.kind)
  if (!ask) return
  const answer = await askIn($, ask)
  if (answer.how === 'none') return
  await change($, x => stopSettled(x, answer, now(), Date.now()))
  tell($, `${TAG} ${stopText(p, answer, true)}`)
}

// A question that ends Claude's call whatever the answer, as the old state stands. After Esc it stays open for the band's
// Answer button: still says it can be answered, settle acts on the answer and says what Claude hears.
// ponytail: held in memory, so a reload or a new session loses the button and Claude has to ask again; keep it in the run if that bites.
type HeldAsk = { still: () => Promise<boolean>; settle: (a: Answer) => Promise<string> }
let closedAsk: (HeldAsk & { ask: StopAsk }) | undefined
async function askHeld($: $, ask: StopAsk, held: HeldAsk): Promise<Answer> {
  closedAsk = undefined
  const answer = await askIn($, ask)
  if (answer.how === 'none') closedAsk = { ...held, ask }
  void after($)
  return answer
}
async function answerClosed($: $) {
  const held = closedAsk
  if (!held || stopOpen !== undefined) return
  if (!(await held.still())) {
    closedAsk = undefined
    void after($)
    return void $.ui.toast('Sentinel: that question no longer applies. Ask Claude again if you still want it.')
  }
  const answer = await askIn($, held.ask)
  if (answer.how === 'none') return
  closedAsk = undefined
  void after($)
  tell($, `${TAG} ${await held.settle(answer)}`)
}

// The page's answers: one non-empty string for each question, keyed by its text. Anything else is dropped.
function answersOf(a: unknown, questions: Question[]): Record<string, string> | undefined {
  if (!a || typeof a !== 'object') return undefined
  const out: Record<string, string> = {}
  for (const { question } of questions) {
    const v = (a as Record<string, unknown>)[question]
    if (typeof v !== 'string' || !v.trim()) return undefined
    out[question] = v.trim().slice(0, 2000)
  }
  return out
}

async function hashOf($: $, file: string): Promise<string | undefined> {
  return $.fs.read(file).then(text => fnv(String(text)), () => undefined)
}

function lookLabel(tool: string, input: Record<string, unknown>): string {
  const pick = input.file_path ?? input.pattern ?? input.url ?? input.query ?? input.path ?? ''
  const text = String(pick).replace(/\\/g, '/').split('/').slice(-2).join('/')
  return `${tool} ${text}`.trim().slice(0, 80)
}
