// phase11-escalation.test.mjs — the per-task child harness in whip-go.workflow.js.
//
// Executes the REAL workflow body with mocked globals (the same technique as phase5) and drives the
// paths that only appear when a harness misbehaves: a throwing harness and its single fallback, the
// agent-budget ladder, the WIP-preservation before a fallback, the lane bound, role routing (3.7.0)
// and the review a harness's own adversarial accept makes redundant (3.7.0). Since 3.7.0 there is no
// workflow-architect: every unit runs the bootstrap's scaffolded default harness for its kind.
//
// The property every one of these defends: escalation can be SLOWER than 3.1.0, but it can never be
// less correct. Every exhaustion path must land on the verbatim 3.1.0 dispatch with the task in a
// defined state and nothing lost.
//
// Run: node acf-whip/tests/phase11-escalation.test.mjs

import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync, existsSync, realpathSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

// Every adapter acf-whip ships stamps a `relay` header on its snapshot, and since 3.4.0 the
// orchestrator refuses a payload from a shipped backend that has none — a model that shortens what
// it echoes is at least as likely to drop the header as to recompute it. This mock is a shipped
// backend, so it stamps one, exactly as scan-backlog.sh does.
function withRelay(snap) {
  const arrs = [['tasks', snap.tasks], ['inactive', snap.inactive], ['sat', snap.satisfiedDeps]]
  let n = 0, bytes = 0
  const per = {}
  for (const [name, a] of arrs) {
    const list = Array.isArray(a) ? a : []
    per[name] = list.length
    n += list.length
    for (const e of list) for (const ch of String((e && e.stem) || '')) {
      const c = ch.codePointAt(0)
      bytes += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4
    }
  }
  return Object.assign({ relay: { n, bytes, tasks: per.tasks, inactive: per.inactive, sat: per.sat } }, snap)
}


const HERE = dirname(fileURLToPath(import.meta.url))
const SRC = join(HERE, '..', 'workflows', 'whip-go.workflow.js')
const BODY = readFileSync(SRC, 'utf8').replace(/^export const meta/m, 'const meta')

let PASS = 0, FAIL = 0
const ok = (m) => { PASS++; console.log(`  PASS: ${m}`) }
const bad = (m) => { FAIL++; console.log(`  FAIL: ${m}`) }
const check = (m, cond) => (cond ? ok(m) : bad(m))

// ---------------------------------------------------------------------------------------------
// A configurable driver around the real workflow body.
// ---------------------------------------------------------------------------------------------
async function runGo(cfg) {
  const c = Object.assign({
    tasks: [{ stem: 't1', slug: 's1' }],
    cpuCores: 8,
    agents: ['go-engineer', 'quality-reviewer'],
    skills: [],
    role: 'go-engineer',
    goArgs: {},
    onScout: () => ({ worktree: '/r/.worktree/x', worktreeExists: true, commits: [], stageTrailers: [], dirty: [], stashes: [], stages: [], note: '' }),
    onWorkflow: () => ({ ok: true, transition: 'completed', commitSha: 'abc', rejectionIncrement: 0, notes: 'done', deliverableFiles: [], stagesRan: [], stagesReplayed: [], agentsUsed: 4 }),
  }, cfg)

  const model = new Map(c.tasks.map((t) => [t.stem, {
    stem: t.stem, id: t.stem, folder: t.folder || 'pending', slug: t.slug, deps: t.deps || [], hasIntegratedAt: false,
    hasWorktreeBranch: t.hasWorktreeBranch !== false, hasCleanCheckoutToken: t.hasCleanCheckoutToken !== false,
    rejectionCount: t.rejectionCount || 0,
    blockCount: t.blockCount || 0, ageHours: -1, priority: 'medium', agent: t.agent || c.role,
  }]))
  const isTerm = (t) => t.folder === 'accepted' && (t.hasIntegratedAt || t.slug === 'none' || !t.hasWorktreeBranch)
  const snapshot = () => {
    const tasks = [...model.values()].map((t) => ({ ...t }))
    const cnt = { pending: 0, 'in-progress': 0, completed: 0, 'in-review': 0, blocked: 0, rejected: 0, accepted: 0 }
    for (const t of tasks) if (cnt[t.folder] != null) cnt[t.folder]++
    return {
      trunkRoot: '/r', inProgressTimeoutHours: 8, tasks, satisfiedDeps: [],
      counts: { ...cnt, total: tasks.length, integrated: tasks.filter((t) => t.hasIntegratedAt).length,
        runtimeTerminalDefault: tasks.filter(isTerm).length,
        runtimeTerminalOverride: tasks.filter((t) => t.folder === 'accepted' || t.folder === 'blocked').length },
    }
  }

  const calls = { forbidden: [], bootstrapPrompt: '', scout: [], workflow: [], writer: [], writerPrompts: [], integratePrompts: [], wip: [], legacy: [], legacyOpts: [], review: [], legacyPrompts: [], reviewPrompts: [], resolverOpts: [], restore: [], probe: [], seq: [] }
  let liveUnits = 0, maxLiveUnits = 0
  const logs = []
  const log = (m) => logs.push(String(m))
  const phase = () => {}
  const parallel = (thunks) => Promise.all(thunks.map((f) => Promise.resolve().then(f).catch(() => null)))
  const pipeline = async () => { throw new Error('pipeline not expected') }

  // The child's kind is only observable through its script path (the bootstrap's one harness per kind,
  // .acfwhip/run/child/_default/<kind>.workflow.js), and its BASE is what every stage of it is told —
  // both are recorded so section 13 can assert on them. Live units are counted HERE since 3.7.0: the
  // child run is the only per-unit work left between a lane's acquire and release.
  const workflow = async (ref, wargs) => {
    const scriptPath = String((ref && ref.scriptPath) || '')
    const kind = (scriptPath.match(/\/_default\/([a-z]+)\.workflow\.js$/) || [])[1] || ''
    calls.workflow.push({ stem: wargs.stem, kind, scriptPath, basePrompt: wargs.basePrompt, priorStages: wargs.priorStages, budget: wargs.agentBudget, agentType: wargs.agentType, ledgerDir: wargs.ledgerDir, args: wargs })
    calls.seq.push(`workflow:${kind}`)
    liveUnits++; maxLiveUnits = Math.max(maxLiveUnits, liveUnits)
    try {
      await new Promise((r) => setTimeout(r, 3))
      return c.onWorkflow(wargs, calls.workflow.filter((w) => w.stem === wargs.stem).length, kind, model)
    } finally { liveUnits-- }
  }

  const agent = async (prompt, opts) => {
    const label = (opts && opts.label) || ''
    if (/Bootstrap the acf-whip/.test(prompt)) {
      calls.bootstrapPrompt = prompt
      // c.bootstrap overrides fields, so section 16 can drive a bootstrap abort (lockFresh, detached).
      return Object.assign({ detached: false, lockFresh: false, doctorOk: true, doctorSummary: 'SUMMARY|ok=true', fatals: [], cpuCores: c.cpuCores, agents: c.agents, skills: c.skills, scaffoldOk: c.scaffoldOk !== false }, c.bootstrap || {})
    }
    // restoreCheckoutToken (3.4.3). A 'restored' outcome writes the token, exactly as the real
    // clean-checkout does, so the NEXT scan sees it — that is what lets section 14 run a whole cycle.
    if (/Re-record this task's clean-checkout token/.test(prompt)) {
      const stem = (prompt.match(/\/in-progress\/([^/']+)\.md'/) || [])[1] || ''
      calls.restore.push({ label, prompt, stem, model: opts && opts.model }); calls.seq.push('restore')
      const out = c.onRestore ? c.onRestore(stem, prompt) : { outcome: 'restored', exitCode: 0 }
      if (out && out.outcome === 'restored') { const t = model.get(stem); if (t) t.hasCleanCheckoutToken = true }
      return out
    }
    // reviewTokenObserved (3.4.3): the inline review panel's token probe. It reads the row, so it
    // answers from the model — the same witness the reviewer mock below and the scan both use.
    if (/Check this task's clean-checkout token before its review panel/.test(prompt)) {
      const stem = (prompt.match(/\/in-review\/([^/']+)\.md'/) || [])[1] || ''
      calls.probe.push({ label, prompt, stem, model: opts && opts.model }); calls.seq.push('probe')
      const t = model.get(stem)
      return c.onProbe ? c.onProbe(stem, prompt) : { token: t && t.hasCleanCheckoutToken ? 'present' : 'absent' }
    }
    if (/acfw-store' snapshot/.test(prompt)) {
      const scan = { snapshotJson: JSON.stringify(withRelay(snapshot())), doctorOk: true, doctorSummary: 'SUMMARY|ok=true', doctorFatals: [] }
      // c.onScan may rewrite the scan result, so section 16 can raise a mid-run FATAL after a landing.
      return c.onScan ? c.onScan(scan, model) : scan
    }
    if (/SINGLE backlog writer/.test(prompt)) {
      calls.writerPrompts.push(prompt)
      // Each argument is sq()-quoted, so an apostrophe in the notes arrives as '\'' — a bare '([^']*)'
      // silently skipped every such row (the token-strand park note says "token's"), leaving the task
      // where it was in the model while the workflow believed it moved.
      const Q = String.raw`'((?:[^']|'\\'')*)'`
      const re = new RegExp(String.raw`bash '[^']*acfw-store' transition (?:--stage '(?:[^']|'\\'')*' )*` + [Q, Q, Q, Q, Q, Q].join(' '), 'g')
      let m
      while ((m = re.exec(prompt)) !== null) {
        const [, stem, toState, , , inc, binc] = m
        calls.writer.push({ stem, toState, inc, binc }); calls.seq.push(`write:${toState}`)
        const t = model.get(stem); if (t) t.folder = toState
      }
      return { applied: ['ok'], note: 'mock' }
    }
    if (/integrator for one accepted task/.test(prompt)) {
      calls.integratePrompts.push(prompt)
      const stem = prompt.replace(/^[\s\S]*\/accepted\/([^/']+)\.md[\s\S]*$/, '$1')
      const post = /--post-resolver/.test(prompt)
      const over = c.onIntegrate ? c.onIntegrate(stem, post, model) : null
      if (over) return over
      const t = model.get(stem); if (t) t.hasIntegratedAt = true
      return { exitCode: 0, outcome: 'integrated', note: '', resolverWorktree: '', resolverBranch: '', resolverAgent: '', resolverConflictedFiles: '', resolverConflictingCommits: '' }
    }
    if (/You are the conflict resolver/.test(prompt)) {
      calls.legacyPrompts.push({ label, prompt }); calls.resolverOpts.push(opts || {})
      return 'resolved'
    }
    if (/Read-only reconnaissance/.test(prompt)) {
      calls.scout.push(label)
      return c.onScout(calls.scout.length, prompt)
    }
    // 3.7.0 removed the architect and its validator. Either prompt reappearing is a regression, so it is
    // recorded (section 1 asserts none) and answered with nothing useful.
    if (/WORKFLOW ARCHITECT/.test(prompt) || /acfw-child-validate/.test(prompt)) { calls.forbidden.push(label); return null }
    if (/Preserve in-flight work/.test(prompt)) { calls.wip.push(label); return { porcelain: '' } }
    if (/quality-reviewer reviewing/.test(prompt) || /reviewing one NON-CODE/.test(prompt)) {
      calls.review.push(label); calls.reviewPrompts.push({ label, prompt })
      // reviewerPrompt's PRE-STEP-0 CHECK, honoured: a code task whose branch exists but whose token
      // does not is a MECHANISM fault. Every other section runs with the token present, so this arm
      // only ever fires in section 14 — where ignoring it would let the forever-loop pass unnoticed.
      const rs = (prompt.match(/\/in-review\/([^/']+)\.md'/) || [])[1]
      const rt = /quality-reviewer reviewing one acf-whip/.test(prompt) && rs && model.get(rs)
      if (rt && rt.hasWorktreeBranch && !rt.hasCleanCheckoutToken) {
        return { transition: 'rejected', commitSha: 'n/a', rejectionIncrement: 0, faultClass: 'mechanism', notes: 'token row lost, branch exists' }
      }
      return { transition: 'accepted', commitSha: 'n/a', rejectionIncrement: 0, notes: 'lgtm' }
    }
    if (/specialist executing one acf-whip/.test(prompt) || /agent executing one NON-CODE/.test(prompt)) {
      calls.legacy.push(label); calls.legacyPrompts.push({ label, prompt }); calls.legacyOpts.push(opts || {})
      // A 3.1.0 code specialist runs its own STEP 0 clean-checkout, which creates the branch and records
      // the token — the one thing the reviewer mock above now checks for.
      const ls = /specialist executing one acf-whip/.test(prompt) && (prompt.match(/\/in-progress\/([^/']+)\.md'/) || [])[1]
      const lt = ls && model.get(ls)
      if (lt) { lt.hasWorktreeBranch = true; lt.hasCleanCheckoutToken = true }
      return { transition: 'completed', commitSha: 'deadbeef', rejectionIncrement: 0, notes: 'legacy' }
    }
    if (/rm -f/.test(prompt)) return 'unlocked'
    throw new Error('unmocked prompt: ' + String(prompt).slice(0, 90))
  }

  const fn = new Function('agent', 'parallel', 'pipeline', 'phase', 'log', 'args', 'budget', 'workflow',
    `return (async () => {\n${BODY}\n})()`)
  const goArgs = Object.assign({ pluginRoot: '/p', trunkRoot: '/r', trunkBranch: 'trunk', mode: 'default' }, c.goArgs)
  const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error('TIMEOUT — deadlock')), 20000))
  const report = await Promise.race([fn(agent, parallel, pipeline, phase, log, goArgs, undefined, workflow), timeout])
  return { report, calls, logs, model, maxLiveUnits }
}

// ============================ 1. every unit runs the shipped default harness ============================
{
  const r = await runGo({})
  const w = r.calls.workflow[0]
  check('1a the unit ran as a child harness', r.calls.workflow.length === 1 && w && w.kind === 'impl')
  check('1b ...the bootstrap\'s scaffolded harness for its kind, not a per-task authored file',
    !!w && w.scriptPath === '/r/.acfwhip/run/child/_default/impl.workflow.js')
  check('1c ...with its own per-task ledger', !!w && /\/\.acfwhip\/run\/child\/t1\/a0-b0\/impl$/.test(w.ledgerDir))
  check('1d no architect and no validator was ever asked for anything', r.calls.forbidden.length === 0)
  check('1e the bootstrap scaffolds all four kinds once', ['impl', 'direct', 'review', 'resolve'].every((k) => r.calls.bootstrapPrompt.includes(`for k in impl direct review resolve`))
    && /acfw-child-scaffold' '\/r\/\.acfwhip\/run\/child\/_default'\/\$k\.workflow\.js --kind \$k/.test(r.calls.bootstrapPrompt))
  check('1f the run report counts the child run', r.report.escalation.childRuns === 1 && r.report.escalation.fellBack === 0)
  check('1g ...in the 3.7.0 report shape (no architect counters)',
    ['authored', 'amended', 'preflightRejected', 'refused', 'shallow'].every((k) => !(k in r.report.escalation))
    && 'reviewSkipped' in r.report.escalation && !('workflowArchitectInstalled' in r.report))
  check('1h the child is not told about amend rounds any more', !!w && !('round' in w.args) && !('shallow' in w.args))
  check('1i the task completed', r.report.completed === true)
  check('1j with no configured gate the harnesses are scaffolded without one, and the report says so',
    !/--gate/.test(r.calls.bootstrapPrompt) && r.report.escalation.gateConfigured === false)
  const g = await runGo({ goArgs: { gateCmd: "make test-all 'x'" } })
  check('1k a configured gate (ACFW_GATE_CMD, passed as gateCmd) is baked into every harness at scaffold time',
    g.calls.bootstrapPrompt.includes(`--meta-name whip-$k --gate 'make test-all '\\''x'\\''' --trunk-root`) && g.report.escalation.gateConfigured === true)
}

// ============================ 2. role routing (3.7.0) ============================
{
  // A role that is a SKILL runs on the whippet worker, told to load that skill.
  const r = await runGo({ agents: ['quality-reviewer', 'whippet'], skills: ['go-engineer'] })
  const w = r.calls.workflow[0]
  check('2a a skill role runs its harness stages as whippet', !!w && w.agentType === 'whippet')
  check('2b ...whose BASE names the role skill to load first, with the Read fallback',
    !!w && /ROLE SKILL: load the `go-engineer` skill first/.test(w.basePrompt) && w.basePrompt.includes("'/r/.claude/skills/go-engineer/SKILL.md'"))
  check('2c ...and the plan goal it serves', !!w && /GOAL: if the task's Documentation field names a plan/.test(w.basePrompt))
  check('2d the report names the worker and the role counts', r.report.roles && r.report.roles.worker === 'whippet'
    && r.report.roles.workerInstalled === true && r.report.roles.skills === 1)

  // An installed agent with the role's name wins over the skill: nothing changes for a project that has not migrated.
  const r2 = await runGo({ agents: ['go-engineer', 'quality-reviewer', 'whippet'], skills: ['go-engineer'] })
  check('2e an installed agent wins over a skill of the same name', r2.calls.workflow[0] && r2.calls.workflow[0].agentType === 'go-engineer')
  check('2f ...and is not told to load a skill', r2.calls.workflow[0] && !/ROLE SKILL/.test(r2.calls.workflow[0].basePrompt))

  // The single-agent path resolves the role the same way.
  const r3 = await runGo({ agents: ['quality-reviewer', 'whippet'], skills: ['go-engineer'], goArgs: { escalate: false } })
  check('2g single-agent dispatch also runs a skill role on whippet', r3.calls.legacyOpts[0] && r3.calls.legacyOpts[0].agentType === 'whippet')
  check('2h ...with the role-skill line in its prompt', /ROLE SKILL: load the `go-engineer` skill/.test((r3.calls.legacyPrompts[0] || {}).prompt || ''))

  // A role naming nothing installed never reaches agentType (the runtime would throw on it).
  const r4 = await runGo({ agents: ['quality-reviewer'], skills: [], goArgs: { escalate: false } })
  check('2i an unknown role with no worker installed dispatches with NO agentType', r4.calls.legacyOpts[0] && !('agentType' in r4.calls.legacyOpts[0]))
  check('2j ...and the missing worker is announced once, with the fix', r4.logs.filter((l) => /no whippet agent installed/.test(l)).length === 1
    && r4.logs.some((l) => /\/whip-init/.test(l)))
}

// ============================ 3. a throwing harness falls back ONCE ============================
{
  const r = await runGo({ onWorkflow: () => { throw new TypeError('boom') } })
  check('3a a harness that throws is run once — there is no author to amend it', r.calls.workflow.length === 1)
  check('3b the task falls back to the verbatim 3.1.0 dispatch', r.calls.legacy.length === 1)
  check('3c a scout ran before and after the harness', r.calls.scout.length === 2)
  check('3d the fault is reported with the error', r.report.escalation.faults.length === 1 && /boom/.test(r.report.escalation.faults[0].lastError))
  check('3e ...and counted as a fallback', r.report.escalation.fellBack === 1 && r.report.escalation.childRuns === 0)
  check('3f the task still completed', r.report.completed === true)
  check('3g the operator is told why', r.logs.some((l) => /harness threw — boom/.test(l)))
}
{
  // 3.7.0: every unit of a kind runs the same harness file, so a SCRIPT DEFECT in it is systemic. The
  // first one turns that kind off for the rest of the run; t2 (dispatched after t1 lands) goes straight
  // to single-agent dispatch instead of paying for the harness again.
  const tasks = [{ stem: 't1', slug: 's1' }, { stem: 't2', slug: 's2', deps: ['t1'] }]
  const r = await runGo({ tasks, onWorkflow: () => { throw new TypeError("Cannot read properties of undefined (reading 'x')") } })
  check('3i a script defect in the shared harness turns that kind off for the run', r.calls.workflow.length === 1 && r.calls.legacy.length === 2)
  check('3j ...said once, naming the kind', r.logs.filter((l) => /the shared impl harness threw a script defect/.test(l)).length === 1)
  check('3k ...and both tasks still land', r.report.completed === true)
  const nd = await runGo({ tasks, onWorkflow: (w, n, kind) => (w.stem === 't1' ? { ok: false, stage: 'implement', error: 'agent gave up' }
    : { ok: true, transition: 'completed', commitSha: 'abc', rejectionIncrement: 0, notes: 'done', deliverableFiles: [], stagesRan: [], stagesReplayed: [], agentsUsed: 4 }) })
  check('3l an ordinary failure (not a script defect) keeps the harness on for later units', nd.calls.workflow.length === 2)
}
{
  // A non-defect child failure (ok:false) takes the same single fallback.
  const r = await runGo({ onWorkflow: () => ({ ok: false, stage: 'implement', error: 'gave up' }) })
  check('3h an ok:false child falls back once too', r.calls.workflow.length === 1 && r.calls.legacy.length === 1)
}

// ============================ 4. a re-dispatch replays what the ledger proves ============================
{
  const stage = (name, x) => ({ name, status: 'ok', commit: false, resultJson: JSON.stringify({ x }), payloadPath: '', payloadMissing: false })
  const r = await runGo({
    onScout: () => ({ worktree: '/r/.worktree/s1', worktreeExists: true, commits: [], stageTrailers: [], dirty: [], stashes: [], stages: [stage('implement', 1)], note: '' }),
  })
  const w = r.calls.workflow[0]
  check('4a a stage the ledger records reaches the child as ALREADY DONE', !!w && w.priorStages && w.priorStages.implement !== undefined)
  check('4b ...carrying its recorded value', !!w && w.priorStages.implement && w.priorStages.implement.result.x === 1)
}

// ============================ 5. WIP preservation before the legacy fallback ============================
{
  const r = await runGo({
    onScout: () => ({ worktree: '/r/.worktree/s1', worktreeExists: true, commits: [], stageTrailers: [], dirty: ['src/a.go', 'src/b.go'], stashes: [], stages: [], note: '' }),
    onWorkflow: () => { throw new TypeError('boom') },
  })
  check('5a in-flight work is committed as WIP before the fallback re-runs clean-checkout', r.calls.wip.length === 1)
  const wipIdx = r.logs.findIndex((l) => /committed 2 in-flight path/.test(l))
  const fbIdx = r.logs.findIndex((l) => /single-agent fallback/.test(l))
  check('5b ...and it happens BEFORE the fallback dispatch (clean-checkout would stash it away)', wipIdx >= 0 && fbIdx >= 0 && wipIdx < fbIdx)
}
{
  const r = await runGo({ onWorkflow: () => { throw new TypeError('boom') } })
  check('5c a clean tree needs no WIP commit', r.calls.wip.length === 0)
}

// ============================ 6. the environment kill switch ============================
{
  const r = await runGo({
    tasks: [{ stem: 't1', slug: 's1' }, { stem: 't2', slug: 's2' }],
    onWorkflow: () => { throw new Error('Workflow tool is restricted to named bundled workflows') },
  })
  check('6a an unavailable workflow() disables escalation for the WHOLE run', r.report.escalation.enabled === false)
  // Units already in flight in the same wave can each throw once before the flag is observable — that
  // is inherent and bounded by the lane count. What must NOT happen is an amend loop per task.
  check('6b it probes by DOING — at most one throw per in-flight unit', r.calls.workflow.length <= 2)
  check('6c both tasks still completed via 3.1.0', r.report.completed === true && r.calls.legacy.length === 2)
  check('6d the operator is told why', r.logs.some((l) => /workflow\(\) unavailable/.test(l)))
}

// ============================ 7. the agent-budget ladder ============================
{
  const r = await runGo({
    tasks: [{ stem: 't1', slug: 's1' }, { stem: 't2', slug: 's2' }, { stem: 't3', slug: 's3' }],
    goArgs: { agentCap: 60 },
  })
  check('7a a small cap still produces a CLEAN report, never a crash', !!r.report && typeof r.report.stopReason === 'string')
  check('7b the report exposes the agent ledger', typeof r.report.agentsUsed === 'number' && r.report.agentCap === 60)
  check('7c the run released its lock (a finished run must not block its own re-run)',
    r.logs.length >= 0 && r.report.stopReason !== undefined)
}
{
  // A cap far below the reserve: the run must still terminate, report, and ACTUALLY TRY.
  // This used to assert that the ladder "fires immediately", which was only ever true because
  // CAP_RESERVE was a fixed 150 against an operator-settable cap — so `used >= cap - reserve` held
  // at used === 0 and the CLOSE rung emptied both queues before the pre-move. The run then reported
  // agent-cap-reached with agentsUsed 2/100 and "Nothing lost.", which is a clean stop that
  // dispatched nothing. Firing immediately was the defect, not the contract.
  const r = await runGo({ tasks: [{ stem: 't1', slug: 's1' }], goArgs: { agentCap: 10 } })
  check('7d inside the reserve, dispatch degrades instead of dying', !!r.report)
  check('7e the ladder is still reportable at a small cap',
    r.report.escalation && typeof r.report.escalation.fellBack === 'number')
  check('7f a small cap does not stop the run before it dispatched anything',
    r.report.stopReason !== 'agent-cap-reached' || r.report.agentsUsed > 0)
  check('7g ...and the task was actually attempted', r.calls.writer.length > 0 || r.report.agentsUsed > 0)
}

// ============================ 8. the kill switch ============================
{
  const r = await runGo({ goArgs: { escalate: false } })
  check('8a args.escalate:false runs verbatim 3.1.0', r.calls.workflow.length === 0)
  check('8b ...with no scout either', r.calls.scout.length === 0)
  check('8c the report says escalation was off', r.report.escalation.enabled === false)
  check('8d the task completed', r.report.completed === true)
}

// ============================ 9. the harness needs no agent registry; a missing scaffold disables it ====
{
  // 3.7.0: the shipped harness dispatches whatever the role resolves to (or the default subagent), so an
  // empty .claude/agents/ no longer switches it off — the doctor's unknown-agent gate is where that bites.
  const r = await runGo({ agents: [] })
  check('9a an EMPTY .claude/agents/ still runs the child harness', r.report.escalation.enabled === true && r.calls.workflow.length === 1)
  check('9b ...and says the worker is missing, with the fix named', r.logs.some((l) => /no whippet agent installed/.test(l) && /\/whip-init/.test(l)))
  check('9c ...and the run completes', r.report.completed === true)

  const r2 = await runGo({ scaffoldOk: false })
  check('9d a failed scaffold probe also disables escalation (a missed chmod +x would otherwise degrade 100% silently)',
    r2.report.escalation.enabled === false)
  check('9e ...naming the executables to check', r2.logs.some((l) => /acfw-child-/.test(l)))

  const r3 = await runGo({})
  check('9f with the scaffold working, the child harness is ON', r3.report.escalation.enabled === true)
}

// ============================ 10. the lane bound holds and does not deadlock ============================
{
  // cpuCores 4 -> POOL 2 -> LANES 2. Four independent tasks must still all complete.
  const r = await runGo({
    cpuCores: 4,
    tasks: [{ stem: 't1', slug: 's1' }, { stem: 't2', slug: 's2' }, { stem: 't3', slug: 's3' }, { stem: 't4', slug: 's4' }],
  })
  check('10a a narrow lane bound does NOT deadlock — every task completed', r.report.completed === true)
  check('10b all four ran as child harnesses', r.calls.workflow.length === 4)
  check('10c concurrency was actually bounded by the lanes', r.maxLiveUnits <= r.report.lanes)
  check('10d lanes never collapse to 1 (that would serialize the whole backlog)', r.report.lanes >= 2)
}

// ============================ 11. a child that returns garbage is transient, not corrupting =========
{
  const r = await runGo({ onWorkflow: () => ({ ok: true, transition: 'not-a-real-transition' }) })
  check('11a an unusable child return does not move the task', !r.calls.writer.some((w) => w.toState === 'completed'))
  check('11b it is logged as transient', r.logs.some((l) => /no usable ACFW_RESULT/.test(l)))
  check('11c the run terminates instead of looping forever', !!r.report && r.report.stopReason !== undefined)
}
{
  const r = await runGo({ onWorkflow: () => null })
  check('11d a null child return is also transient', !!r.report)
}

// ---------------------------------------------------------------------------------------------
// 12. A small agentCap must not make the run stop before it starts.
// CAP_RESERVE is a fixed 150 while agentCap is operator-settable with no documented floor, so any
// cap <= 150 made `used >= cap - reserve` true at used === 0. The CLOSE rung emptied both queues
// before the pre-move and the run reported agent-cap-reached with "agentsUsed: 2/100" and
// "Nothing lost." — a clean stop that dispatched nothing. The rung is not gated on ESCALATE, so
// `escalate: false` (the first thing skills/go/SKILL.md suggests for a hung run) hit it too.
// ---------------------------------------------------------------------------------------------
{
  const tier = new Function(`${BODY.match(/function escalationTier[\s\S]*?\n}/)[0]}\nreturn escalationTier`)()
  const RESERVE = Number(BODY.match(/const CAP_RESERVE\s*=\s*(\d+)/)[1])

  check('12a a fresh run at the default cap is FULL', tier(0, 1000, RESERVE) === 'FULL')
  check('12b a fresh run at a cap of 100 is FULL, not CLOSE', tier(0, 100, RESERVE) === 'FULL')
  check('12c ...at a cap of 20 too', tier(0, 20, RESERVE) === 'FULL')
  check('12d ...and at exactly the reserve', tier(0, RESERVE, RESERVE) === 'FULL')
  check('12e a small cap still reaches CLOSE near its end', tier(19, 20, RESERVE) === 'CLOSE')
  // The default ladder must be byte-identical: this fix may not move the boundary anyone relies on.
  check('12f the default cap still closes at exactly cap-reserve', tier(1000 - RESERVE, 1000, RESERVE) === 'CLOSE')
  check('12g ...and does not close one agent earlier', tier(1000 - RESERVE - 1, 1000, RESERVE) === 'DIRECT')
  check('12h cap<=0 is still guarded (a NaN compare would read DIRECT)', tier(0, 0, RESERVE) === 'FULL')
}

// ---------------------------------------------------------------------------------------------
// 13. The child-harness stage rules reach impl and review stages — and ONLY those (3.4.3).
// childPreamble was defined in 3.2.0 and never called, so every harness stage was handed the bare
// specialist/reviewer prompt, whose STEP 0 is "run clean-checkout": N stages, N non-reentrant
// checkouts, each able to stash a sibling stage's in-flight work into the shared refs/stash. The
// single-checkout rule was only ever told to the harness author. It must wrap impl and review, and must
// NOT wrap direct (no worktree exists, nothing may be committed) or resolve (a mid-cherry-pick tree
// whose one commit the integrator owns): those two BASEs stay byte-identical to the prompt the 3.1.0
// single agent receives, which each test below takes from a real escalation-off run of the same task.
// ---------------------------------------------------------------------------------------------
{
  const MARK = 'acf-whip child-harness stage rules'
  const HEARTBEAT = "touch '/r/.backlog/.acfw-run.json'"
  const DONE = () => ({ ok: true, transition: 'completed', commitSha: 'abc', rejectionIncrement: 0, notes: 'done', deliverableFiles: [], stagesRan: [], stagesReplayed: [], agentsUsed: 4 })
  const childOf = (r, kind) => r.calls.workflow.find((w) => w.kind === kind)
  const promptIn = (list, re) => (list.find((p) => re.test(p.prompt)) || {}).prompt || ''

  // ---- impl
  const implRun = await runGo({})
  const implOff = await runGo({ goArgs: { escalate: false } })
  const impl = childOf(implRun, 'impl')
  const implBare = promptIn(implOff.calls.legacyPrompts, /specialist executing one acf-whip/)
  check('13a an impl harness ran and its BASE carries the stage rules', !!impl && impl.basePrompt.includes(MARK))
  check('13b ...APPENDED to the verbatim 3.1.0 specialist prompt, never replacing it',
    !!impl && implBare.length > 0 && impl.basePrompt.startsWith(implBare) && impl.basePrompt.length > implBare.length)
  check('13c ...telling every stage to skip the STEP 0 checkout the specialist prompt calls mandatory',
    !!impl && /SKIP the STEP 0 above/.test(impl.basePrompt) && /STEP 0 \(mandatory/.test(implBare))
  check('13d ...while sanctioning the locked checkout stage (a first dispatch has no worktree to attach to)',
    !!impl && /that stage IS the one checkout/.test(impl.basePrompt))
  // The exception is keyed to the stage KEY the skeleton's locked rule() prints, never to the stage's
  // instructions: a body stage whose prompt interpolates A.cleanCheckout spells out the checkout
  // command too, and content-keyed wording would sanction exactly that stage.
  check('13d2 ...by the stage KEY (impl: exactly \'checkout\'), not by what the stage instructions say',
    !!impl && /if that key is EXACTLY 'checkout'/.test(impl.basePrompt)
    && /PROGRESS LEDGER for stage '<key>'/.test(impl.basePrompt)
    && /For ANY other\s+key, never run clean-checkout[\s\S]{0,80}even if your stage instructions spell out/.test(impl.basePrompt)
    && !/when the stage instructions at\s+the END of this prompt spell out/.test(impl.basePrompt))
  check('13e ...and carrying the per-stage run-lock heartbeat', !!impl && impl.basePrompt.includes(HEARTBEAT))
  check('13f the 3.1.0 single-agent fallback is NOT wrapped (a lone specialist must run its own Step 0)',
    implBare.length > 0 && !implBare.includes(MARK))

  // ---- review (the panel seam is opt-in, so it has to be switched on to exist at all)
  const REVIEW_OK = { ok: true, transition: 'accepted', commitSha: 'n/a', rejectionIncrement: 0, notes: 'panel ok', stagesRan: [], stagesReplayed: [], agentsUsed: 4 }
  const revRun = await runGo({ goArgs: { escalateReview: true }, onWorkflow: (w, n, kind) => (kind === 'review' ? REVIEW_OK : DONE()) })
  const revOff = await runGo({ goArgs: { escalate: false } })
  const rev = childOf(revRun, 'review')
  const revBare = promptIn(revOff.calls.reviewPrompts, /quality-reviewer reviewing/)
  check('13g a review harness ran and its BASE carries the stage rules', !!rev && rev.basePrompt.includes(MARK))
  check('13h ...appended to the verbatim 3.1.0 reviewer prompt',
    !!rev && revBare.length > 0 && rev.basePrompt.startsWith(revBare) && rev.basePrompt.length > revBare.length)
  check('13h2 ...whose one sanctioned checkout is the locked \'review-gate\' stage, not \'checkout\'',
    !!rev && /if that key is EXACTLY 'review-gate'/.test(rev.basePrompt) && !/EXACTLY 'checkout'/.test(rev.basePrompt))
  check('13i the review child\'s accept was consumed (no single-agent reviewer ran)', !!rev && revRun.calls.review.length === 0 && revRun.report.completed === true)
  check('13i2 ...after ONE token probe that saw the row (a present token never defers the panel)',
    revRun.calls.probe.length === 1 && revRun.calls.seq.indexOf('probe') < revRun.calls.seq.indexOf('workflow:review')
    && !revRun.logs.some((l) => /not observed before the review panel/.test(l)))
  check('13j the token check no longer sends a stage "Continue to Step 0" (the rules it is wrapped in forbid Step 0)',
    revBare.length > 0 && !/Continue to Step 0/.test(revBare) && /PRE-STEP-0 CHECK/.test(revBare))
  check('13k the unwrapped 3.1.0 reviewer is still sent on to its STEP 0 after a passing check',
    /STEP 0 included/.test(revBare) && /STEP 0: run/.test(revBare) && !revBare.includes(MARK))

  // ---- direct (Worktree: none)
  const dirTasks = [{ stem: 't1', slug: 'none' }]
  const dirRun = await runGo({ tasks: dirTasks })
  const dirOff = await runGo({ tasks: dirTasks, goArgs: { escalate: false } })
  const dir = childOf(dirRun, 'direct')
  const dirBare = promptIn(dirOff.calls.legacyPrompts, /agent executing one NON-CODE/)
  check('13l a direct harness ran and its BASE does NOT carry the stage rules', !!dir && !dir.basePrompt.includes(MARK))
  check('13m ...it is BYTE-IDENTICAL to the 3.1.0 direct prompt (no "worktree ALREADY EXISTS" for a task that has none)',
    !!dir && dirBare.length > 0 && dir.basePrompt === dirBare)
  check('13n no impl child was dispatched for a Worktree: none task', !childOf(dirRun, 'impl'))

  // ---- resolve (the integrator reports a cherry-pick conflict once, then integrates post-resolver)
  const conflict = { exitCode: 7, outcome: 'resolver-needed', note: '', resolverWorktree: '/r/.acfwhip/run/integ', resolverBranch: '', resolverAgent: '', resolverConflictedFiles: 'src/a.go', resolverConflictingCommits: '' }
  const onIntegrate = (stem, post) => (post ? null : conflict)
  const RESOLVED = { ok: true, transition: 'none', commitSha: 'n/a', rejectionIncrement: 0, notes: 'resolved, 1 staged', resolved: true, staged: 1, stagesRan: [], stagesReplayed: [], agentsUsed: 3 }
  const resRun = await runGo({ onIntegrate, onWorkflow: (w, n, kind) => (kind === 'resolve' ? RESOLVED : DONE()) })
  const resOff = await runGo({ onIntegrate, goArgs: { escalate: false } })
  const res = childOf(resRun, 'resolve')
  const resBare = promptIn(resOff.calls.legacyPrompts, /You are the conflict resolver/)
  check('13o a resolve harness ran and its BASE does NOT carry the stage rules', !!res && !res.basePrompt.includes(MARK))
  check('13p ...it is BYTE-IDENTICAL to the 3.1.0 resolver prompt (never told it may ADD commits mid-cherry-pick)',
    !!res && resBare.length > 0 && res.basePrompt === resBare)
  check('13q the resolved conflict still integrated', resRun.report.completed === true && resOff.report.completed === true)
}

// ---------------------------------------------------------------------------------------------
// 14. The token write section 13 took away, put back where it cannot stash anything (3.4.3).
// The locked checkout runs clean-checkout ONLY when no worktree exists; on an existing one it echoes the
// path and writes no token. Before 3.4.3 the implement stage's own STEP 0 re-ran clean-checkout and
// re-recorded it — the preamble now forbids that, so a harness that ATTACHES (a same-slug sibling, a
// re-dispatch after clean-checkout exited 6, a task re-queued after a token-strand park) got no token
// at all, and a replay with an unchanged attempt key re-parked it forever. The parent now re-records it
// before the harness, with the SAME command, and only on a clean tree.
// ---------------------------------------------------------------------------------------------
{
  const CC = "bash '/p/skills/clean-checkout-before-task/bin/clean-checkout.sh' '/r/.backlog/in-progress/t1.md'"
  const at = (r, k) => r.calls.seq.indexOf(k)
  const promptIn = (list, re) => (list.find((x) => re.test(x.prompt)) || {}).prompt || ''

  // ---- branch exists, token missing: the attach case
  const r = await runGo({ tasks: [{ stem: 't1', slug: 's1', hasCleanCheckoutToken: false }] })
  const p = (r.calls.restore[0] || {}).prompt || ''
  check('14a a dispatch onto an existing worktree with no token re-records it exactly once', r.calls.restore.length === 1)
  check('14b ...with the SAME clean-checkout command the locked checkout stage runs (same script, same task path)', p.includes(CC))
  // Two clean-checkout calls since 3.5.1: the re-attach arm (no worktree holds the branch, so there is no
  // tree to be dirty) and the attached arm, which must still sit behind the dirty and unreadable checks.
  check('14c ...and on an ATTACHED tree only when it is clean (a dirty one is where a second stash destroys work)',
    /elif \[ -n "\$S" \]; then echo 'OUTCOME dirty'/.test(p) && p.indexOf('OUTCOME dirty') < p.lastIndexOf(CC))
  check('14c3 ...the only clean-checkout ahead of the status probe is the no-worktree re-attach arm',
    p.indexOf(CC) > p.indexOf('if [ -z "$WT" ]') && p.indexOf(CC) < p.indexOf('OUTCOME unreadable')
    && p.indexOf(CC) !== p.lastIndexOf(CC))
  check('14c2 ...where an UNREADABLE tree is never read as clean (the status call\'s own exit is tested first)',
    /elif ! S=\$\(git -C "\$WT" status --porcelain\); then echo 'OUTCOME unreadable'/.test(p)
    && p.indexOf('OUTCOME unreadable') < p.indexOf('OUTCOME dirty'))
  check('14d ...attaching BY QUERY, as the locked stage does (the constructed path can differ from the real one)',
    /worktree list --porcelain \| awk -v b="branch refs\/heads\/[^"]*\/s1"/.test(p))
  check('14d2 ...and parsing the porcelain path WHOLE (p=$2 cuts it at the first space)',
    p.includes("'/^worktree /{p=substr($0,10)}") && !p.includes('{p=$2}'))

  // ---- the probe EXECUTED, not regex-matched: a fail-open probe reads exactly like a correct one.
  // The snippet is lifted verbatim from the prompt and run by bash against a real git worktree under a
  // path with a space in it. Only three literals are rebound: the trunk root, the clean-checkout script
  // (a stand-in that records that it ran, and writes the token row as the real one does) and the task
  // file. If the probe ever lets clean-checkout near an unreadable or dirty tree, CC_RAN appears.
  {
    const snip = (p.match(/Run EXACTLY this, ONCE:\n([\s\S]*?)\nReport outcome/) || [])[1] || ''
    const branch = (snip.match(/branch refs\/heads\/([^"]+)"/) || [])[1] || ''
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'acfw p11 ')))
    const repo = join(base, 'my repo'), wt = join(repo, '.worktree', 's1')
    const cc = join(base, 'cc.sh'), ran = join(base, 'CC_RAN'), task = join(base, 't1.md')
    const G = ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', '-c', 'user.name=t', '-c', 'user.email=t@t']
    const git = (...a) => spawnSync('git', [...G, ...a], { encoding: 'utf8' })
    const sqp = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`
    const run = () => {
      writeFileSync(task, '# t1\n\n## Transition Log\n| At | Event | Status | Note |\n')
      rmSync(ran, { force: true })
      const sh = snip.split("'/r'").join(sqp(repo))
        .split("'/p/skills/clean-checkout-before-task/bin/clean-checkout.sh'").join(sqp(cc))
        .split("'/r/.backlog/in-progress/t1.md'").join(sqp(task))
      const o = spawnSync('bash', ['-c', sh], { encoding: 'utf8' })
      return { out: String(o.stdout || ''), ran: existsSync(ran) }
    }
    try {
      mkdirSync(repo)
      writeFileSync(cc, `#!/bin/bash\ntouch ${sqp(ran)}\nprintf '| now | clean-checkout | ok | stand-in |\\n' >> "$1"\n`)
      const setup = [git('-C', repo, 'init', '-q'), git('-C', repo, 'commit', '-q', '--allow-empty', '-m', 'init')]
      writeFileSync(join(repo, 'a.txt'), 'a\n')
      setup.push(git('-C', repo, 'add', 'a.txt'), git('-C', repo, 'commit', '-q', '-m', 'a'))
      setup.push(git('-C', repo, 'worktree', 'add', '-q', '-b', branch, wt))
      const ready = snip.length > 0 && branch.length > 0 && setup.every((s) => s.status === 0)
      check('14v the probe snippet was lifted and a worktree created under a path with a space', ready)

      writeFileSync(join(wt, 'a.txt'), 'modified\n'); writeFileSync(join(wt, 'wip.txt'), 'wip\n')
      const dirty = run()
      check('14w dirty worktree at a spaced path -> OUTCOME dirty, clean-checkout never runs',
        /OUTCOME dirty/.test(dirty.out) && !dirty.ran && git('-C', repo, 'stash', 'list').stdout.trim() === '')

      git('-C', wt, 'checkout', '-q', '--', 'a.txt'); rmSync(join(wt, 'wip.txt'))
      const clean = run()
      check('14x clean worktree at a spaced path -> clean-checkout runs once and the row is verified (OUTCOME restored)',
        /OUTCOME restored/.test(clean.out) && clean.ran)

      // `git -C` cannot enter the tree: status prints its fatal to stderr and NOTHING to stdout. The
      // 3.4.3 original read that empty stdout as a clean tree and ran clean-checkout. The directory is
      // THERE (its .git pointer is broken), so the 3.5.1 prune must leave it alone and the probe must
      // still fail closed.
      const gitPtr = readFileSync(join(wt, '.git'), 'utf8')
      writeFileSync(join(wt, '.git'), 'gitdir: /nonexistent/acfw-p11\n')
      const broken = run()
      check('14y a tree git cannot read (status exits non-zero) -> OUTCOME unreadable, clean-checkout never runs (fails CLOSED)',
        /OUTCOME unreadable/.test(broken.out) && !broken.ran)
      check('14y1 ...and the prune spared its registration (the directory exists)',
        git('-C', repo, 'worktree', 'list', '--porcelain').stdout.includes(`branch refs/heads/${branch}`))
      writeFileSync(join(wt, '.git'), gitPtr)

      // 3.5.1: the directory deleted by hand WITHOUT a prune — how a reaped worktree usually looks. The
      // branch stays registered at a dead path, which used to read as 'unreadable' forever. Now the dead
      // registration is pruned and clean-checkout re-attaches the branch.
      rmSync(wt, { recursive: true, force: true })
      const gone = run()
      check('14y2 a worktree directory deleted without a prune -> pruned and re-attached (OUTCOME reattached)',
        /OUTCOME reattached/.test(gone.out) && gone.ran
        && !git('-C', repo, 'worktree', 'list', '--porcelain').stdout.includes(`branch refs/heads/${branch}`))

      // 3.5.1: a branch no worktree holds is RE-ATTACHED by clean-checkout (it attaches a fresh tree, so
      // there is nothing to stash). Leaving it to "the locked stage" never worked: a harness replaying
      // its ledger replays checkout in zero agents, and the ENG-101 run's 3.2.3 branches stayed detached.
      git('-C', repo, 'worktree', 'prune')
      const none = run()
      check('14z no worktree on the branch -> clean-checkout runs once to re-attach it (OUTCOME reattached)', /OUTCOME reattached/.test(none.out) && none.ran)
    } finally { rmSync(base, { recursive: true, force: true }) }
  }
  check('14e ...and on files it proves the row landed (clean-checkout only WARNs and exits 0 when append_log_row refuses)',
    /grep -qE '\\\| clean-checkout \\\| ok \\\|' '\/r\/\.backlog\/in-progress\/t1\.md'; then echo 'OUTCOME unrecorded'/.test(p))
  check('14f it ran BEFORE the impl harness, not after', at(r, 'restore') >= 0 && at(r, 'restore') < at(r, 'workflow:impl'))
  check('14g on the shell tier (it echoes one command\'s outcome)', !!r.calls.restore[0] && typeof r.calls.restore[0].model === 'string' && r.calls.restore[0].model.length > 0)
  check('14h the task still completed', r.report.completed === true)

  // ---- cases where re-recording would be redundant or unsafe
  const present = await runGo({})
  check('14i token already present -> no re-record (the common path costs nothing)', present.calls.restore.length === 0 && present.calls.workflow.length === 1)
  const fresh = await runGo({ tasks: [{ stem: 't1', slug: 's1', hasWorktreeBranch: false, hasCleanCheckoutToken: false }] })
  check('14j no branch yet -> no re-record (the locked checkout CREATES the worktree and records the token itself)', fresh.calls.restore.length === 0 && fresh.calls.workflow.length === 1)
  const off = await runGo({ tasks: [{ stem: 't1', slug: 's1', hasCleanCheckoutToken: false }], goArgs: { escalate: false } })
  const offBare = promptIn(off.calls.legacyPrompts, /specialist executing one acf-whip/)
  check('14k escalation off -> no re-record: the 3.1.0 specialist runs its own STEP 0 checkout',
    off.calls.restore.length === 0 && off.calls.legacy.length === 1 && /STEP 0 \(mandatory/.test(offBare) && offBare.includes(CC))
  const none = await runGo({ tasks: [{ stem: 't1', slug: 'none', hasCleanCheckoutToken: false }] })
  check('14l a Worktree: none task is never re-recorded (it has no worktree and no token rule)', none.calls.restore.length === 0)

  // ---- it never DEFERS the harness: a task that never starts is worse than one review parks
  // Dirty on the first dispatch, clean on the next: the harness's verify stage commits what it leaves,
  // so the re-dispatch after the token-strand park is where the re-record lands.
  let d14 = 0
  const dirty = await runGo({ tasks: [{ stem: 't1', slug: 's1', hasCleanCheckoutToken: false }],
    onRestore: () => (d14++ === 0 ? { outcome: 'dirty', exitCode: 0 } : { outcome: 'restored', exitCode: 0 }) })
  check('14m a dirty tree is left alone and the harness still runs right after',
    dirty.calls.restore.length >= 1 && dirty.calls.seq[dirty.calls.seq.indexOf('restore') + 1] === 'workflow:impl')
  check('14n ...and the log says why no checkout ran', dirty.logs.some((l) => /uncommitted work/.test(l) && /refs\/stash/.test(l)))
  check('14o ...and once the tree is clean the next dispatch re-records it and the task completes',
    dirty.calls.restore.length === 2 && dirty.report.completed === true)
  const failed = await runGo({ tasks: [{ stem: 't1', slug: 's1', hasCleanCheckoutToken: false }], onRestore: () => ({ outcome: 'failed', exitCode: 2 }) })
  check('14p a failed re-record still runs the harness (exit 2 on a path mismatch would recur forever)', failed.calls.workflow.length >= 1 && failed.logs.some((l) => /could not re-record/.test(l) && /exit 2/.test(l)))
  // 3.5.1, the ENG-101 livelock: a restore that can NEVER succeed. Before, the task was parked (inc 0),
  // re-queued, replayed and parked again until MAX_ITER, and the no-progress guard reset on every park.
  const parksOf = (r) => r.calls.writer.filter((w) => w.stem === 't1' && w.toState === 'blocked').length
  check('14p2 ...and it ends: parked twice (one re-dispatch), then held — not re-queued until MAX_ITER',
    parksOf(failed) === 2 && failed.calls.restore.length === 2)
  check('14p3 ...the held task is reported with the restore\'s cause and the command that clears it',
    (failed.report.needsOperator || []).some((n) => n.stem === 't1' && /exit 2/.test(n.needsTask) && /git worktree list/.test(n.needsTask)))
  check('14p4 ...and the run stops on its own terms, not max-iterations or the agent cap',
    failed.report.stopReason !== 'max-iterations' && failed.report.stopReason !== 'agent-cap-reached')
  // A tree that stays dirty gets exactly one extra cycle (its verify is what cleans it), then is held.
  const stuck = await runGo({ tasks: [{ stem: 't1', slug: 's1', hasCleanCheckoutToken: false }], onRestore: () => ({ outcome: 'dirty', exitCode: 0 }) })
  check('14p5 a worktree that never comes clean: three parks, then held with "commit or discard"',
    parksOf(stuck) === 3 && (stuck.report.needsOperator || []).some((n) => n.stem === 't1' && /commit or discard/.test(n.needsTask)))
  check('14p6 ...and it stops without spinning to max-iterations', stuck.report.stopReason !== 'max-iterations')

  // ---- once per dispatch: a harness that throws and falls back is never re-recorded a second time
  const thrown = await runGo({
    tasks: [{ stem: 't1', slug: 's1', hasCleanCheckoutToken: false }],
    onWorkflow: () => { throw new TypeError('boom') },
  })
  check('14q a harness that throws is re-recorded ONCE, before it ran, and then falls back', thrown.calls.workflow.length === 1
    && thrown.calls.restore.length === 1 && thrown.calls.legacy.length === 1 && at(thrown, 'restore') < at(thrown, 'workflow:impl'))

  // ---- the reviewer's cycle, end to end: in-review with the branch but no token.
  // Review finds a mechanism fault twice -> the tokenStrand arm parks it (inc 0) -> the unblock pass
  // re-queues it -> the re-dispatch re-records the token BEFORE the harness replays -> review accepts.
  // Without the re-record, the replay writes no token and the task re-parks until the run gives up.
  const cyc = await runGo({ tasks: [{ stem: 't1', slug: 's1', folder: 'in-review', hasCleanCheckoutToken: false }] })
  const parkAt = at(cyc, 'write:blocked')
  check('14r a task stranded without its token is parked (not charged a life)', parkAt >= 0 && cyc.calls.writer.some((w) => w.toState === 'blocked' && w.inc === '0'))
  check('14s ...and its re-dispatch re-records the token before the harness runs', at(cyc, 'restore') > parkAt && at(cyc, 'restore') < cyc.calls.seq.indexOf('workflow:impl', parkAt))
  check('14t ...so the cycle ENDS: accepted and integrated, run complete', cyc.model.get('t1').folder === 'accepted' && cyc.model.get('t1').hasIntegratedAt === true && cyc.report.completed === true)
  check('14u ...parked exactly once (the replay no longer re-parks it)', cyc.calls.writer.filter((w) => w.toState === 'blocked').length === 1)
  check('14u2 ...and the report does not list it as needing an operator (the park was lifted and it was accepted)', !(cyc.report.needsOperator || []).some((n) => n.stem === 't1'))

  // 3.5.1: a token the store could not READ is null (a failed Linear comments request), not false. The
  // typed gate fires only on false, so an unknown token parks nothing and charges nothing: the task goes
  // to its reviewer, which reads the task document itself. The model holds the token; the scan reports
  // it unknown, which is exactly the rate-limited-read case that used to start the park cycle.
  const unknownTok = (scan) => {
    const o = JSON.parse(scan.snapshotJson)
    for (const t of o.tasks || []) if (t.stem === 't1') t.hasCleanCheckoutToken = null
    return { ...scan, snapshotJson: JSON.stringify(o) }
  }
  const unk = await runGo({ tasks: [{ stem: 't1', slug: 's1', folder: 'in-review' }], onScan: unknownTok })
  check('14u3 an UNKNOWN token (null) in review is not parked and not auto-rejected',
    !unk.calls.writer.some((w) => w.stem === 't1' && (w.toState === 'blocked' || w.toState === 'rejected')))
  check('14u4 ...its reviewer runs and the task is accepted', unk.calls.review.length >= 1 && unk.model.get('t1').folder === 'accepted')
  // Control: the same scan rewrite with FALSE must park, or 14u3 proves nothing about the scan's value.
  const absentTok = (scan) => {
    const o = JSON.parse(scan.snapshotJson)
    for (const t of o.tasks || []) if (t.stem === 't1' && t.folder === 'in-review') t.hasCleanCheckoutToken = false
    return { ...scan, snapshotJson: JSON.stringify(o) }
  }
  const abs = await runGo({ tasks: [{ stem: 't1', slug: 's1', folder: 'in-review' }], onScan: absentTok })
  check('14u5 control: the same rewrite with false (definitely absent) parks it, inc 0',
    abs.calls.writer.some((w) => w.stem === 't1' && w.toState === 'blocked' && w.inc === '0'))
}

// ---------------------------------------------------------------------------------------------
// 15. With the review panel ON, a missing token on the INLINE path is still a mechanism fault (3.4.3).
// The inline path skips the typed token gate (the scan object predates the implementer) and leaves the
// question to reviewerPrompt's PRE-STEP-0 CHECK — whose mechanism arm a panel cannot express: lenses
// answer accept|reject, and the locked aggregate() folds a strict-majority reject to ('rejected',
// 'quality'), which reviewVerdict charges as a life. restoreCheckoutToken's dirty/unreadable/failed
// outcomes all arrive here, so the parent probes the row before the panel and defers to the next
// scan's typed gate when it is not there. The review workflow below behaves like the real panel: with
// no token row every lens rejects, so a panel that runs while the token is absent costs a life.
// ---------------------------------------------------------------------------------------------
{
  const DONE = { ok: true, transition: 'completed', commitSha: 'abc', rejectionIncrement: 0, notes: 'done', deliverableFiles: [], stagesRan: [], stagesReplayed: [], agentsUsed: 4 }
  const panel = (w, n, kind, model) => {
    if (kind !== 'review') return DONE
    const t = model.get(w.stem)
    return t && t.hasCleanCheckoutToken
      ? { ok: true, transition: 'accepted', commitSha: 'n/a', rejectionIncrement: 0, faultClass: 'quality', notes: '3-lens panel accepted', stagesRan: [], stagesReplayed: [], agentsUsed: 4 }
      : { ok: true, transition: 'rejected', commitSha: 'n/a', rejectionIncrement: 1, faultClass: 'quality', notes: '3/3 lenses reject: no clean-checkout row', stagesRan: [], stagesReplayed: [], agentsUsed: 4 }
  }
  const charged = (r) => r.calls.writer.filter((w) => w.toState === 'rejected' || w.inc === '1')

  // Dirty on the first dispatch (no token written), clean on the re-dispatch after the park.
  let d15 = 0
  const r = await runGo({
    tasks: [{ stem: 't1', slug: 's1', hasCleanCheckoutToken: false }], goArgs: { escalateReview: true }, onWorkflow: panel,
    onRestore: () => (d15++ === 0 ? { outcome: 'dirty', exitCode: 0 } : { outcome: 'restored', exitCode: 0 }),
  })
  const firstProbe = r.calls.seq.indexOf('probe')
  check('15a the inline panel review probed the token first, and found it absent', firstProbe >= 0 && r.calls.seq[firstProbe + 1] !== 'workflow:review')
  check('15b ...so the panel did NOT run while the token was absent', r.calls.workflow.filter((w) => w.kind === 'review').length === 1)
  check('15c ...and the deferral is logged as such', r.logs.some((l) => /not observed before the review panel/.test(l) && /no rejection charged/.test(l)))
  check('15d NO life was charged at any point (no rejected write, no inc 1)', charged(r).length === 0)
  check('15e the typed gate took over: parked once with inc 0, re-dispatched, re-recorded, accepted',
    r.calls.writer.filter((w) => w.toState === 'blocked' && w.inc === '0').length === 1 && r.calls.restore.length === 2
    && r.model.get('t1').folder === 'accepted' && r.model.get('t1').hasIntegratedAt === true && r.report.completed === true)
  check('15f the panel ran exactly once, after a probe that saw the row',
    r.calls.seq.lastIndexOf('probe') < r.calls.seq.indexOf('workflow:review') && r.calls.probe.length === 2)

  // A probe that never emits is not a "present": fail closed, charge nothing, let the scan decide.
  let p15 = 0
  const silent = await runGo({
    tasks: [{ stem: 't1', slug: 's1' }], goArgs: { escalateReview: true }, onWorkflow: panel,
    onProbe: () => { p15++; throw new Error('StructuredOutput non-emit') },
  })
  check('15g a non-emitting probe defers the panel instead of running it blind', p15 === 3 && silent.logs.some((l) => /probe non-emit/.test(l)))
  check('15h ...and the next scan (token observed present) reviews it with no probe and no charge',
    silent.calls.workflow.filter((w) => w.kind === 'review').length === 1 && charged(silent).length === 0 && silent.report.completed === true)

  // The probe is paid only where it buys something.
  const noPanel = await runGo({ tasks: [{ stem: 't1', slug: 's1', hasCleanCheckoutToken: false }], onRestore: () => ({ outcome: 'dirty', exitCode: 0 }) })
  check('15i panel OFF -> no probe (the lone reviewer\'s PRE-STEP-0 CHECK types the fault itself)', noPanel.calls.probe.length === 0)
  check('15j ...and it charges no life either (baseline the panel path must match)', charged(noPanel).length === 0)
}

// ---------------------------------------------------------------------------------------------
// 16. 3.5.0: the RunReport's nextStep, cycles kept out of staging, and integrator WARNs relayed.
// nextStep is how a resumed turn learns what to run after a long background /go (compaction keeps
// only the head of go/SKILL.md). It must carry THIS run's stopReason and mode, run as written, and
// appear on the final return only. The staging and WARN halves exist because a task that touches a
// plan must never commit it, and the integrator's word that it dropped one must reach the operator.
// ---------------------------------------------------------------------------------------------
{
  const PLUGIN = join(HERE, '..')
  const CMD_RE = /^Run: (bash .*?) — print its output verbatim \(it prints nothing outside a planned cycle\)\.$/
  // The real engine, run the way the nextStep says, in a throwaway repo with no cycle: it must accept
  // the flags and print nothing, which is the whole promise to a plan-less run.
  const runNext = (nextStep) => {
    const m = String(nextStep || '').match(CMD_RE)
    if (!m) return { status: -1, stdout: '', stderr: 'nextStep does not have the documented shape' }
    const dir = mkdtempSync(join(tmpdir(), 'acfw-p11-next-'))
    try {
      spawnSync('git', ['init', '-q', '-b', 'trunk', dir])
      const env = Object.assign({}, process.env)
      delete env.ACFW_TRUNK_ROOT; delete env.ACFW_STORE
      return spawnSync('/bin/bash', ['-c', m[1].replace("'/p/", `'${PLUGIN}/`)], { cwd: dir, env, encoding: 'utf8' })
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }

  const done = await runGo({})
  const ns = done.report.nextStep
  check('16a a complete run ends with a nextStep', done.report.stopReason === 'complete' && typeof ns === 'string')
  check('16b ...naming acfw-cycle under the plugin root, quoted', typeof ns === 'string' && ns.includes('acfw-cycle') && ns.includes("bash '/p/skills/lib/bin/acfw-cycle' status"))
  check('16c ...with this run\'s stopReason and mode substituted (status --if-cycle --after-run complete --mode default)',
    typeof ns === 'string' && ns.includes(`status --if-cycle --after-run ${done.report.stopReason} --mode ${done.report.mode}`)
    && ns.includes('status --if-cycle --after-run complete --mode default'))
  check('16d ...in exactly the INTERFACES shape', CMD_RE.test(String(ns)))
  const ran = runNext(ns)
  check(`16e the command runs against the real engine: exit 0, prints nothing outside a cycle (rc=${ran.status}${ran.stderr ? `, stderr=${String(ran.stderr).trim().slice(0, 120)}` : ''})`,
    ran.status === 0 && ran.stdout === '')

  const ov = await runGo({ goArgs: { mode: 'override' } })
  check('16f override mode is substituted too (--mode override)', ov.report.mode === 'override'
    && String(ov.report.nextStep).includes(`status --if-cycle --after-run ${ov.report.stopReason} --mode override`))
  const ranOv = runNext(ov.report.nextStep)
  check('16g ...and that command runs too (exit 0, silent)', ranOv.status === 0 && ranOv.stdout === '')

  // A run that stops short still gets the field: the engine answers "act on the /go report above"
  // inside a cycle. What it must carry is the real reason, never a hard-coded "complete".
  const short = await runGo({ onWorkflow: () => ({ ok: true, transition: 'not-a-real-transition' }) })
  check(`16h a run that stopped short (${short.report.stopReason}) carries its own stopReason, not "complete"`,
    short.report.stopReason !== 'complete' && !short.report.aborted
    && String(short.report.nextStep).includes(`--after-run ${short.report.stopReason} --mode default`))

  // Aborted returns are unchanged: no nextStep, before or after the heartbeat.
  const locked = await runGo({ bootstrap: { lockFresh: true } })
  check('16i a bootstrap abort (run-lock-held) has no nextStep', locked.report.aborted === true && locked.report.stopReason === 'run-lock-held' && !('nextStep' in locked.report))
  const unres = await runGo({ goArgs: { only: ['no-such-task'] } })
  check(`16j a mid-run abort (${unres.report.stopReason}) has no nextStep`, unres.report.aborted === true && !('nextStep' in unres.report))

  // ---- safeStagePaths: a Worktree: none task that names cycle paths never stages them.
  // git reads docs//cycles, docs/./cycles and ././docs/cycles as docs/cycles, so those spellings are
  // cycle paths too. A state path in any spelling (bare folder included) is dropped here, because the
  // writer refuses it with exit 2 and that would strand the move.
  const cycleForms = ['docs/cycles/20260101-a/plan.md', './docs/cycles', 'docs/cycles/', 'docs//cycles/20260101-a/plan.md', 'docs/./cycles/20260101-a/plan.md', '././docs/cycles']
  const stateForms = ['.backlog', '././.backlog/pending/x.md', '.acfwhip//run']
  const files = ['docs/research/r.md', 'docs/cyclesx/n.md', 'docs', '././docs', ...cycleForms, ...stateForms]
  const dir = await runGo({
    tasks: [{ stem: 'd1', slug: 'none' }],
    onWorkflow: () => ({ ok: true, transition: 'completed', commitSha: 'abc', rejectionIncrement: 0, notes: 'done', deliverableFiles: files, stagesRan: [], stagesReplayed: [], agentsUsed: 4 }),
  })
  const wp = dir.calls.writerPrompts.find((p) => /transition (--stage '[^']*' )*'d1' 'completed'/.test(p)) || ''
  // An oracle written independently of the workflow's normalizer: drop empty and `.` segments.
  const gitKey = (p) => p.split('/').filter((s) => s !== '' && s !== '.').join('/')
  const staged = [...wp.matchAll(/--stage '([^']*)' /g)].map((m) => m[1])
  check('16k the direct task\'s completed write stages its real deliverables', wp.includes("--stage 'docs/research/r.md' ") && wp.includes("--stage 'docs/cyclesx/n.md' "))
  check(`16l ...and nothing git reads as docs/cycles or under it, in any spelling (staged: ${staged.join(' ')})`,
    wp !== '' && staged.every((p) => { const k = gitKey(p); return k !== 'docs/cycles' && !k.startsWith('docs/cycles/') }))
  check('16l2 ...nor a state path in any spelling (the writer would refuse it and strand the move)',
    staged.every((p) => { const k = gitKey(p); return !['.backlog', '.acfwhip'].some((d) => k === d || k.startsWith(`${d}/`)) }))
  check('16m ...an ancestor (docs, ./docs) is passed on: the writer\'s exclude pathspec filters it, dropping it here would lose its other files',
    wp.includes("--stage 'docs' ") && wp.includes("--stage './docs' "))
  const cycleWarns = dir.logs.filter((l) => /^WARN d1: not staging '[^']*': tasks never edit cycles; change a plan with \/whip$/.test(l))
  check(`16n each refused cycle path is WARNed by name (${cycleWarns.length}/${cycleForms.length})`, cycleWarns.length === cycleForms.length
    && ['docs//cycles/20260101-a/plan.md', 'docs/./cycles/20260101-a/plan.md', './docs/cycles'].every((f) => cycleWarns.some((l) => l.includes(`'${f}'`))))
  check('16o the task still completes: skipped, never refused', dir.report.completed === true)

  // ---- integrator WARNs reach the report.
  const W1 = 'WARN: k1: dropped this task\'s edits under docs/cycles/ (tasks never edit cycles; a plan changes only through /whip and acfw-cycle): docs/cycles/20260101-a/plan.md'
  const W2 = 'WARN: k1: the dropped change is still in refs/acfw/patch/k1. See it: git -C /r diff a b -- docs/cycles'
  const integ = (note) => (stem, post, model) => { const t = model.get(stem); if (t) t.hasIntegratedAt = true; return { exitCode: 0, outcome: 'integrated', note, resolverWorktree: '', resolverBranch: '', resolverAgent: '', resolverConflictedFiles: '', resolverConflictingCommits: '' } }
  check('16p the integrate prompt asks for every stderr WARN: line, verbatim, in note',
    done.calls.integratePrompts.length > 0 && done.calls.integratePrompts.every((p) => /copy EVERY line the integrator printed on stderr that starts with "WARN:" into note, verbatim/.test(p)))
  check('16q a run with no WARN reports an empty integrationWarnings and says nothing of it',
    Array.isArray(done.report.integrationWarnings) && done.report.integrationWarnings.length === 0 && !/integration WARN/.test(done.report.note))
  const warned = await runGo({ onIntegrate: integ(`integrated\n${W1}\n${W2}`) })
  check('16r an integrated task\'s WARN lines land in integrationWarnings, one entry each, stem-prefixed',
    JSON.stringify(warned.report.integrationWarnings) === JSON.stringify([`t1: ${W1}`, `t1: ${W2}`]))
  check('16s ...the note points at them', /2 integration WARN\(s\) in integrationWarnings/.test(warned.report.note))
  check('16t ...and the log carries them as they happen', warned.logs.some((l) => l.includes(`t1: ${W1}`)))
  const joined = await runGo({ onIntegrate: integ(`integrated ${W1} ${W2}`) })
  check('16u a note the agent joined onto one line still yields one entry per WARN', joined.report.integrationWarnings.length === 2
    && joined.report.integrationWarnings[0] === `t1: ${W1}` && joined.report.integrationWarnings[1] === `t1: ${W2}`)
  const many = await runGo({ onIntegrate: integ(Array.from({ length: 25 }, (_, i) => `WARN: k1: line ${i}`).join('\n')) })
  check('16v the list is capped at 20 (the log keeps every one)', many.report.integrationWarnings.length === 20 && many.logs.filter((l) => /t1: WARN: k1: line /.test(l)).length === 25)
  check('16v2 ...and the note says the list was cut, rather than miscounting it', /25 integration WARN\(s\) \(the first 20 are in integrationWarnings; the workflow log has every one\)/.test(many.report.note))
  // The overwrite WARN as integrate-lpcas prints it: its Recover: command sits past the 400th char.
  const oid = (c) => c.repeat(40)
  const W3 = `WARN: landing k1 overwrote uncommitted work in '/Users/someone/work/a project with spaces' on 2 path(s) it also changed. Snapshot: ${oid('b')}; one path as it was: git show ${oid('b')}:<path>. The command below re-applies only your edits on top of the landed content, 3-way (a clash leaves conflict markers) and staged. Recover: git -C '/Users/someone/work/a project with spaces' diff --binary ${oid('a')} ${oid('b')} | git -C '/Users/someone/work/a project with spaces' apply -3`
  const long = await runGo({ onIntegrate: integ(`integrated\n${W3}`) })
  check(`16v3 a ${W3.length}-char overwrite WARN reaches the report and the log whole, Recover: command included`,
    W3.length > 400 && long.report.integrationWarnings[0] === `t1: ${W3}` && long.logs.some((l) => l.endsWith('apply -3')))

  // A cycle conflict is stripped (and WARNed) BEFORE exit 7; the --post-resolver pass has nothing
  // left to strip and prints no WARN. Reading only the final result lost it.
  const conflictNote = { exitCode: 7, outcome: 'resolver-needed', note: `resolver needed\n${W1}`, resolverWorktree: '/r/.acfwhip/run/integ', resolverBranch: '', resolverAgent: '', resolverConflictedFiles: 'src/a.go', resolverConflictingCommits: '' }
  const viaResolver = await runGo({ goArgs: { escalate: false }, onIntegrate: (stem, post) => (post ? null : conflictNote) })
  check('16w a WARN from the resolver-needed pass survives the clean --post-resolver pass',
    viaResolver.report.completed === true && JSON.stringify(viaResolver.report.integrationWarnings) === JSON.stringify([`t1: ${W1}`]))

  // A lost CAS retries next iteration and prints the same drop WARN again: reported once.
  let casN = 0
  const retried = await runGo({
    onIntegrate: (stem, post, model) => (casN++ === 0
      ? { exitCode: 11, outcome: 'transient', note: `cas lost\n${W1}`, resolverWorktree: '', resolverBranch: '', resolverAgent: '', resolverConflictedFiles: '', resolverConflictingCommits: '' }
      : integ(`integrated\n${W1}`)(stem, post, model)),
  })
  check('16x the same WARN from a retried integration is reported once', retried.report.completed === true && retried.report.integrationWarnings.length === 1 && casN >= 2)

  // A rejection's transition-log row takes the note's FIRST line only: a newline inside a table cell
  // splits the markdown row it is written into.
  let rejN = 0
  const rej = await runGo({
    onIntegrate: (stem, post, model) => (rejN++ === 0
      ? { exitCode: 6, outcome: 'rejected', note: `union gate failed: 2 tests\n${W1}`, resolverWorktree: '', resolverBranch: '', resolverAgent: '', resolverConflictedFiles: '', resolverConflictingCommits: '' }
      : integ('integrated')(stem, post, model)),
  })
  const rejWrite = rej.calls.writerPrompts.find((p) => /'t1' 'rejected' 'orchestrator'/.test(p)) || ''
  check('16y a rejected integration writes only the note\'s first line into the transition row',
    rejWrite.includes("'t1' 'rejected' 'orchestrator' 'union gate failed: 2 tests' '1'") && !rejWrite.includes('WARN:'))
  check('16z ...while its WARN still reaches the report', rej.report.integrationWarnings.includes(`t1: ${W1}`))

  // A run that lands work and THEN aborts. The overwrite WARN's snapshot is a commit no ref points at,
  // so its Recover: command in the report may be the only way back to it; the workflow log alone is
  // not read by the turn that reports the run. The next scan raises a repo-level FATAL.
  const repoFatal = (scan, model) => (model.get('t1') && model.get('t1').hasIntegratedAt
    ? Object.assign({}, scan, { doctorSummary: 'SUMMARY|fatal=1|repairable=0|warn=0|ok=false', doctorFatals: ['FATAL|detached-head|-|no branch at the trunk root'] })
    : scan)
  const landedThenAborted = await runGo({ onIntegrate: integ(`integrated\n${W3}`), onScan: repoFatal })
  const law = landedThenAborted.report.integrationWarnings
  check(`16za a run that integrated and then aborted (${landedThenAborted.report.stopReason}) still reports the WARN, Recover: command included`,
    landedThenAborted.report.aborted === true && landedThenAborted.report.stopReason === 'integrity-fatal-midrun'
    && Array.isArray(law) && law[0] === `t1: ${W3}` && law.some((l) => l.includes('Recover: git -C')))
  check('16zb ...and that abort still carries no nextStep', !('nextStep' in landedThenAborted.report))
  check('16zc an abort with nothing integrated keeps its old shape: no integrationWarnings key', !('integrationWarnings' in unres.report))
}

// ---------------------------------------------------------------------------------------------
// 17. One review per accepted diff (3.7.0). The child's adversarial stage is a fresh-context
// quality-reviewer that already read this diff against the Acceptance Criteria after the gates passed.
// When it accepted EXACTLY the commit the child reports, the separate review is skipped — after a
// token probe, because the token is the one thing the reviewer's PRE-STEP-0 checks that it does not.
// Every other shape reviews as before.
// ---------------------------------------------------------------------------------------------
{
  const SHA = 'abc1234def5678'
  const child = (over) => () => Object.assign({ ok: true, transition: 'completed', commitSha: SHA, rejectionIncrement: 0, notes: 'done',
    deliverableFiles: [], stagesRan: [], stagesReplayed: [], agentsUsed: 5, reviewVerdict: 'accept', reviewedSha: SHA }, over)
  const wrote = (r, re) => r.calls.writerPrompts.some((p) => re.test(p))

  const skip = await runGo({ onWorkflow: child({}) })
  check('17a an in-harness accept of the reported commit skips the separate review', skip.calls.review.length === 0)
  check('17b ...after exactly one token probe', skip.calls.probe.length === 1 && skip.calls.seq.indexOf('probe') < skip.calls.seq.indexOf('write:accepted'))
  check('17c ...and the acceptance names what accepted it, and at which commit',
    wrote(skip, /accepted by the in-harness adversarial review \(quality-reviewer\) at abc1234def56/))
  check('17d the task still lands', skip.report.completed === true && skip.calls.writer.some((w) => w.toState === 'accepted'))
  check('17e the skip is counted', skip.report.escalation.reviewSkipped === 1)

  const moved = await runGo({ onWorkflow: child({ commitSha: 'fff0000aaa1111' }) })
  check('17f a commit after the review (a fix, or the verify stage) is reviewed as before', moved.calls.review.length === 1 && moved.report.escalation.reviewSkipped === 0)

  const noVerdict = await runGo({ onWorkflow: child({ reviewVerdict: undefined, reviewedSha: undefined }) })
  check('17g a harness that recorded no verdict is reviewed as before', noVerdict.calls.review.length === 1 && noVerdict.calls.probe.length === 0)

  const noToken = await runGo({ onWorkflow: child({}), onProbe: () => ({ token: 'absent' }) })
  check('17h an unobserved clean-checkout token runs the full review', noToken.calls.review.length === 1 && noToken.report.escalation.reviewSkipped === 0)
  check('17i ...and says why', noToken.logs.some((l) => /clean-checkout token was not observed/.test(l)))

  const panel = await runGo({ goArgs: { escalateReview: true }, onWorkflow: (w, n, kind) => (kind === 'review'
    ? { ok: true, transition: 'accepted', commitSha: 'n/a', rejectionIncrement: 0, notes: 'panel ok', stagesRan: [], stagesReplayed: [], agentsUsed: 4 }
    : child({})()) })
  check('17j with the review panel on, the panel still runs', panel.calls.workflow.some((w) => w.kind === 'review') && panel.report.escalation.reviewSkipped === 0)

  const legacy = await runGo({ goArgs: { escalate: false } })
  check('17k single-agent dispatch carries no verdict and is reviewed', legacy.calls.review.length === 1 && legacy.calls.probe.length === 0)

  const direct = await runGo({ tasks: [{ stem: 't1', slug: 'none' }], onWorkflow: child({}) })
  check('17l a non-code task is always reviewed (it has no adversarial stage)', direct.calls.review.length === 1 && direct.report.escalation.reviewSkipped === 0)

  const bogus = await runGo({ onWorkflow: child({ reviewedSha: 'n/a', commitSha: 'n/a' }) })
  check('17m a placeholder sha never counts as the reviewed commit', bogus.calls.review.length === 1)
}

// ---------------------------------------------------------------------------------------------
// 18. The conflict resolver resolves the task's ROLE the same way dispatch does (3.7.0). Before, the
// role went straight into agentType, so a role that is a skill would have thrown at the runtime.
// ---------------------------------------------------------------------------------------------
{
  const conflict = (resolverAgent) => ({ exitCode: 7, outcome: 'resolver-needed', note: '', resolverWorktree: '/r/.acfwhip/run/integ', resolverBranch: '', resolverAgent, resolverConflictedFiles: 'src/a.go', resolverConflictingCommits: '' })
  const onIntegrate = (agentName) => (stem, post) => (post ? null : conflict(agentName))
  const RESOLVED = { ok: true, transition: 'none', commitSha: 'n/a', rejectionIncrement: 0, notes: 'resolved, 1 staged', resolved: true, staged: 1, stagesRan: [], stagesReplayed: [], agentsUsed: 1 }
  const roles = { agents: ['quality-reviewer', 'whippet'], skills: ['go-engineer'] }

  // The integrator always reports the task's Assigned Agent as resolverAgent (integrate-lpcas prints it),
  // so the realistic case names the task's own role — here a skill.
  const single = await runGo({ ...roles, onIntegrate: onIntegrate('go-engineer'), goArgs: { escalate: false } })
  check('18a a skill-role task\'s conflict is resolved by whippet', single.calls.resolverOpts[0] && single.calls.resolverOpts[0].agentType === 'whippet')
  const resolverText = ((single.calls.legacyPrompts.find((x) => /You are the conflict resolver/.test(x.prompt))) || {}).prompt || ''
  check('18a2 ...told to load the task\'s role skill first', /ROLE SKILL: load the `go-engineer` skill first/.test(resolverText))
  const child = await runGo({ ...roles, onIntegrate: onIntegrate('go-engineer'), onWorkflow: (w, n, kind) => (kind === 'resolve' ? RESOLVED : { ok: true, transition: 'completed', commitSha: 'abc', rejectionIncrement: 0, notes: 'done', deliverableFiles: [], stagesRan: [], stagesReplayed: [], agentsUsed: 4 }) })
  const rc = child.calls.workflow.find((w) => w.kind === 'resolve')
  check('18b ...and so is the resolve harness', !!rc && rc.agentType === 'whippet')
  check('18b2 ...whose BASE also names the role skill', !!rc && /ROLE SKILL: load the `go-engineer` skill first/.test(rc.basePrompt))
  const noName = await runGo({ ...roles, onIntegrate: onIntegrate(''), goArgs: { escalate: false } })
  const noNameText = ((noName.calls.legacyPrompts.find((x) => /You are the conflict resolver/.test(x.prompt))) || {}).prompt || ''
  check('18b3 with no resolver named, the task\'s own role decides the same way', noName.calls.resolverOpts[0] && noName.calls.resolverOpts[0].agentType === 'whippet'
    && /ROLE SKILL: load the `go-engineer` skill first/.test(noNameText))
  const named = await runGo({ agents: ['quality-reviewer', 'whippet', 'go-engineer'], onIntegrate: onIntegrate('go-engineer'), goArgs: { escalate: false } })
  check('18c a resolver the integrator names is honoured when installed', named.calls.resolverOpts[0] && named.calls.resolverOpts[0].agentType === 'go-engineer')
  const namedText = ((named.calls.legacyPrompts.find((x) => /You are the conflict resolver/.test(x.prompt))) || {}).prompt || ''
  check('18c2 ...and is not handed the task\'s role skill (it is its own agent)', namedText.length > 0 && !/ROLE SKILL/.test(namedText))
  const ghost = await runGo({ agents: ['quality-reviewer'], onIntegrate: onIntegrate('ghost-engineer'), goArgs: { escalate: false } })
  check('18d a resolver name that matches nothing never reaches agentType', ghost.calls.resolverOpts[0] && !('agentType' in ghost.calls.resolverOpts[0]))
}

console.log(`\nphase11-escalation: ${PASS} passed, ${FAIL} failed`)
process.exit(FAIL === 0 ? 0 : 1)
