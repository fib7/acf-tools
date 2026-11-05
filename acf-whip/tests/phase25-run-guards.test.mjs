// phase25-run-guards.test.mjs — the run notices when it is not where it thinks it is (3.7.1).
//
// A 3.7.0 field report: the scanner began reporting a task worktree as trunkRoot, and the workflow
// carried on, because it never compared what the snapshot said with what it was started on. These
// tests pin the three stops that were missing, the verify stage's re-observation (a recorded failure
// replayed `none` forever under an unchanged attempt key), and the publish rule in every worker prompt.
//
// Run: node acf-whip/tests/phase25-run-guards.test.mjs

import { readFileSync, mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync, execSync } from 'node:child_process'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')
const SRC = join(ROOT, 'workflows', 'whip-go.workflow.js')
const SCAFFOLD = join(ROOT, 'skills', 'lib', 'bin', 'acfw-child-scaffold')
const text = readFileSync(SRC, 'utf8')

let PASS = 0, FAIL = 0
const ok = (m) => { PASS++; console.log(`  PASS: ${m}`) }
const bad = (m) => { FAIL++; console.log(`  FAIL: ${m}`) }
const check = (m, cond) => (cond ? ok(m) : bad(m))

const WORK = mkdtempSync(join(tmpdir(), 'acfw-p25m-'))

// ============================ trunkDrift, pure ============================
console.log('== trunkDrift ==')
{
  const a = text.indexOf('// <scheduler-pure>'), b = text.indexOf('// </scheduler-pure>')
  let trunkDrift = null
  try { trunkDrift = new Function('mode', `${text.slice(a, b)}\nreturn trunkDrift;`)('default') } catch (e) { /* not defined yet */ }
  check('trunkDrift lives in the pure block', typeof trunkDrift === 'function')
  if (typeof trunkDrift === 'function') {
    const roots = ['/r', '/real/r']
    check('same root and branch: no drift', trunkDrift({ trunkRoot: '/r', trunkBranch: 'main' }, roots, 'main') === null)
    check('the physical spelling of the root: no drift', trunkDrift({ trunkRoot: '/real/r', trunkBranch: 'main' }, roots, 'main') === null)
    const d = trunkDrift({ trunkRoot: '/r/.worktree/backend', trunkBranch: 'worktree/backend' }, roots, 'main')
    check('a task worktree as trunkRoot: drift', typeof d === 'string' && d.length > 0)
    check('...naming the root it saw', typeof d === 'string' && d.includes('/r/.worktree/backend'))
    check('...and the one it was started on', typeof d === 'string' && d.includes("'/r'"))
    check('the branch alone moved: drift', typeof trunkDrift({ trunkRoot: '/r', trunkBranch: 'other' }, roots, 'main') === 'string')
    check('no trunkRoot field: no drift (a third-party adapter may omit it)', trunkDrift({ trunkBranch: 'main' }, roots, 'main') === null)
    check('no trunkBranch field: no drift', trunkDrift({ trunkRoot: '/r' }, roots, 'main') === null)
    check('an empty branch field: no drift', trunkDrift({ trunkRoot: '/r', trunkBranch: '' }, roots, 'main') === null)
    check('no snapshot: no drift', trunkDrift(null, roots, 'main') === null)
  }
}

// ============================ the real workflow, faked agents ============================
const parallel = (thunks) => Promise.all(thunks.map((f) => Promise.resolve().then(f).catch(() => null)))
const noop = () => {}
const body = text.replace(/^export const meta/m, 'const meta')
const compile = () => new Function('agent', 'parallel', 'pipeline', 'phase', 'log', 'args', 'budget', 'workflow',
  `return (async () => {\n${body}\n})()`)

function withRelay(snap) {
  const n = (snap.tasks || []).length
  let bytes = 0
  for (const t of snap.tasks || []) bytes += Buffer.byteLength(t.stem)
  return { relay: { n, bytes, tasks: n, inactive: 0, sat: 0 }, ...snap }
}
const counts = (n) => ({ pending: n, 'in-progress': 0, completed: 0, 'in-review': 0, blocked: 0, rejected: 0, accepted: 0, integrated: 0, total: n, runtimeTerminalDefault: 0, runtimeTerminalOverride: 0 })
const TASK = { stem: 't1', id: 't1', folder: 'pending', slug: 's1', deps: [], hasIntegratedAt: false, hasWorktreeBranch: false, rejectionCount: 0, blockCount: 0, ageHours: -1, priority: 'medium' }

const goodBoot = { detached: false, lockFresh: false, doctorOk: true, doctorSummary: 'SUMMARY|ok=true', fatals: [], cpuCores: 8, agents: ['quality-reviewer'], skills: [], scaffoldOk: true }

async function runGo({ boot = goodBoot, snap }) {
  const calls = { boot: null, writer: [], unlock: 0, dispatched: 0 }
  const agent = async (prompt, opts) => {
    if (/Bootstrap the acf-whip/.test(prompt)) { calls.boot = prompt; return boot }
    if (/acfw-store' snapshot/.test(prompt)) return { snapshotJson: JSON.stringify(withRelay(snap)), doctorOk: true, doctorSummary: 'SUMMARY|ok=true', doctorFatals: [] }
    if (/SINGLE backlog writer/.test(prompt)) { calls.writer.push(prompt); return { applied: [], note: 'mock' } }
    if (/rm -f/.test(prompt)) { calls.unlock++; return {} }
    calls.dispatched++
    return { transition: 'none', commitSha: 'n/a', rejectionIncrement: 0, notes: 'mock' }
  }
  const report = await compile()(agent, parallel, async () => { throw new Error('no pipeline') }, noop, noop,
    { pluginRoot: '/p', trunkRoot: '/r', trunkBranch: 'main', mode: 'default' }, undefined, async () => { throw new Error('no child') })
  return { report, calls }
}

console.log('== bootstrap ==')
{
  const { report, calls } = await runGo({ boot: { ...goodBoot, trunkRefused: true } })
  check('a refused root aborts the run', report.aborted === true && report.stopReason === 'trunk-root-is-task-worktree')
  check('...and the reason says what to do', /worktree/.test(report.reason || ''))
  const p = calls.boot || ''
  const iInfo = p.indexOf("acfw-store' info"), iLock = p.indexOf('Run-lock check'), iFix = p.indexOf('doctor --fix')
  check('the root check runs before the lock check', iInfo >= 0 && iLock >= 0 && iInfo < iLock)
  check('...and before doctor --fix, which writes', iInfo >= 0 && iFix >= 0 && iInfo < iFix)
  check('the bootstrap reports the physical root', /pwd -P/.test(p) && /trunkRootReal/.test(p))
}
{
  const { report } = await runGo({ boot: { ...goodBoot, doctorOk: false, doctorSummary: '', fatals: [] } })
  check('a doctor that said nothing is not a clean board', report.aborted === true && report.stopReason === 'doctor-unavailable')
}
{
  const { report } = await runGo({ boot: { ...goodBoot, doctorOk: false, doctorSummary: 'SUMMARY|ok=false', fatals: ['FATAL|duplicate-id|t9|two cards'] }, snap: { trunkRoot: '/r', trunkBranch: 'main', counts: counts(0), tasks: [], satisfiedDeps: [], inProgressTimeoutHours: 8 } })
  check('a task-scoped finding still defers to the first scan', report.stopReason !== 'doctor-unavailable')
}
{
  const { report } = await runGo({ boot: { ...goodBoot }, snap: { trunkRoot: '/r', trunkBranch: 'main', counts: counts(0), tasks: [], satisfiedDeps: [], inProgressTimeoutHours: 8 } })
  check('a bootstrap with no trunkRefused field proceeds', report.stopReason !== 'trunk-root-is-task-worktree')
}

console.log('== per iteration ==')
{
  const snap = { trunkRoot: '/r/.worktree/backend', trunkBranch: 'worktree/backend', counts: counts(1), tasks: [TASK], satisfiedDeps: [], inProgressTimeoutHours: 8 }
  const { report, calls } = await runGo({ snap })
  check('the field report: a task worktree as trunkRoot stops the run', report.aborted === true && report.stopReason === 'trunk-drift')
  check('...before any state write', calls.writer.length === 0)
  check('...before any dispatch', calls.dispatched === 0)
  check('...and it releases its lock', calls.unlock >= 1)
  check('...and names the root it saw', (report.reason || '').includes('/r/.worktree/backend'))
}
{
  const snap = { trunkRoot: '/real/r', trunkBranch: 'main', counts: counts(0), tasks: [], satisfiedDeps: [], inProgressTimeoutHours: 8 }
  const { report } = await runGo({ boot: { ...goodBoot, trunkRootReal: '/real/r' }, snap })
  check('the physical spelling reported by the bootstrap is not drift', report.stopReason !== 'trunk-drift')
}
{
  const snap = { trunkRoot: '/real/r', trunkBranch: 'main', counts: counts(0), tasks: [], satisfiedDeps: [], inProgressTimeoutHours: 8 }
  const { report } = await runGo({ snap })
  check('...but it has to have been reported', report.stopReason === 'trunk-drift')
}

console.log('== the turn that reads the report does not publish ==')
// Reproduced live: with integration pinned to default and a project CLAUDE.md saying "push and open a PR
// after any work", every worker obeyed the rule, and then the main thread read the finished report and
// ran git push. The lock was gone by then, so no hook could see a run. After a long background run the
// report is what a resumed turn reliably reads, so the rule has to ride in it.
{
  const snap = { trunkRoot: '/r', trunkBranch: 'main', counts: counts(0), tasks: [], satisfiedDeps: [], inProgressTimeoutHours: 8 }
  const { report } = await runGo({ snap })
  check('a finished run has a report', !report.aborted && typeof report.stopReason === 'string')
  check('the report carries the rule', /git push/.test(report.publishing || '') && /gh pr create/.test(report.publishing || ''))
  check('...says a project instruction does not count', /project/i.test(report.publishing || ''))
  check('...and leaves the door open for a person', /person/i.test(report.publishing || ''))
  const drift = await runGo({ snap: { ...snap, trunkRoot: '/elsewhere' } })
  check('an aborted run reports it too', drift.report.aborted === true && /git push/.test(drift.report.publishing || ''))

  const skill = readFileSync(join(ROOT, 'skills', 'go', 'SKILL.md'), 'utf8')
  const step5 = skill.slice(skill.indexOf('5. When it completes, report the returned `RunReport`'), skill.indexOf('6. Do **not** also run the legacy loop below'))
  check('the skill says so where it says what to do after the report, in either mode', /either mode/i.test(step5) && /git push/.test(step5) && /`publishing`/.test(step5))
  const post = skill.slice(skill.indexOf('## Post-Loop: Final Integration Drain'))
  check('so does the legacy loop', /git push/.test(post) && /either mode/i.test(post))
}

// ============================ the verify stage ============================
console.log('== verify re-observes ==')
function scaffoldImpl() {
  const p = join(WORK, 'impl.workflow.js')
  execFileSync('bash', [SCAFFOLD, p, '--kind', 'impl', '--stem', 's1', '--meta-name', 'whip-impl-s1', '--gate', 'make test'], { encoding: 'utf8' })
  return readFileSync(p, 'utf8').replace(/^export const meta/m, 'const meta')
}
const implSrc = scaffoldImpl()
const stage = (label) => label.replace(/^s1:/, '')
const okVerify = { commits: 1, dirty: 0, headSha: 'abc1234', impure: 0 }
const doneStages = {
  checkout: { status: 'ok', result: { exitCode: 0, worktreePath: '/r/.worktree/sl' } },
  implement: { status: 'ok', result: { transition: 'completed', commitSha: 'x', rejectionIncrement: 0, notes: 'done' } },
  'gate#0': { status: 'ok', result: { passed: true, failingOutput: '', headSha: 'abc1234' } },
  adversarial: { status: 'ok', result: { verdict: 'accept', findings: '', headSha: 'abc1234' } },
}
const baseArgs = (over) => ({
  stem: 's1', slug: 'sl', branch: 'worktree/sl', forkbaseRef: 'refs/acfw/forkbase/sl',
  taskPath: '/r/.backlog/in-progress/s1.md', ledgerDir: '/r/.acfwhip/run/child/s1/a0-b0/impl',
  ledgerBin: '/p/acfw-child-ledger', runLock: '/r/.backlog/.acfw-run.json', basePrompt: 'BASE',
  resultSchema: { type: 'object' }, lensSchema: { type: 'object' }, shellModel: 'haiku', agentBudget: 8, fanoutMax: 3,
  registry: ['go-engineer', 'quality-reviewer'], agentType: 'go-engineer', git: { commits: [], dirty: [], worktree: '/r/.worktree/sl' },
  trunkRoot: '/r', cleanCheckout: '/p/cc.sh', priorStages: {}, ...over,
})
async function runChild(prior, verifyResult, over = {}) {
  const calls = []
  const agent = async (prompt, opts) => { calls.push({ label: (opts && opts.label) || '', prompt }); return verifyResult }
  const fn = new Function('agent', 'parallel', 'pipeline', 'phase', 'log', 'args', 'budget', 'workflow', `return (async () => {\n${implSrc}\n})()`)
  const out = await fn(agent, parallel, async () => {}, noop, noop, baseArgs({ priorStages: prior, ...over }), undefined, undefined)
  return { out, calls }
}
for (const [name, recorded] of [
  // The live run recorded this exact shape: the stage agent writes the ledger, and it wrote its summary
  // rather than the schema, over a tree it had reported dirty. It must not read as a pass.
  ['wrong shape', { transition: 'completed', commitSha: 'old', rejectionIncrement: 0, notes: 'done' }],
  ['impure', { commits: 2, dirty: 0, headSha: 'old', impure: 3 }],
  ['dirty', { commits: 2, dirty: 1, headSha: 'old', impure: 0 }],
  ['no commits', { commits: 0, dirty: 0, headSha: 'old', impure: 0 }],
  ['trunk in the branch', { commits: 1, dirty: 0, headSha: 'old', impure: 0, trunkInBranch: 1 }],
]) {
  const { out, calls } = await runChild({ ...doneStages, verify: { status: 'ok', result: recorded } }, okVerify)
  check(`a recorded '${name}' verify runs again`, calls.filter((c) => stage(c.label) === 'verify').length === 1)
  check(`...and the fresh observation decides (${name})`, out.transition === 'completed' && out.commitSha === 'abc1234')
}
{
  const { out, calls } = await runChild({ ...doneStages, verify: { status: 'ok', result: okVerify } }, null)
  check('a recorded passing verify still replays at zero agents', calls.length === 0 && out.transition === 'completed')
}
{
  const { out } = await runChild({ ...doneStages, verify: { status: 'ok', result: { commits: 0, dirty: 0, headSha: 'old', impure: 0 } } }, { commits: 0, dirty: 0, headSha: 'new', impure: 0 })
  check('a verify that fails again still refuses to report completed', out.transition === 'none')
}
{
  const { out } = await runChild({ ...doneStages }, { ...okVerify, trunkInBranch: 1 })
  check('a stage that merged or reset onto trunk is refused', out.transition === 'none' && /trunk/.test(out.notes))
  const o = await runChild({ ...doneStages }, { ...okVerify, impure: 2 }, { mode: 'override', trunkBranch: 'trunk' })
  check('override parks a branch only a person can clean, naming what to remove', o.out.transition === 'blocked' && /\.backlog/.test(o.out.notes) && o.out.blockedReason === 'environment')
  const d = await runChild({ ...doneStages }, { ...okVerify, impure: 2 }, { mode: 'default', trunkBranch: 'trunk' })
  check('...while default mode still retries an .acfwhip delta as transient', d.out.transition === 'none')
}
{
  const childArgs = text.slice(text.indexOf('function childArgs('), text.indexOf('\nfunction ', text.indexOf('function childArgs(') + 1))
  check('the harness is told the mode and the trunk branch', /\bmode\b/.test(childArgs) && /\btrunkBranch\b/.test(childArgs))
  const none = await runChild({ ...doneStages }, okVerify)
  check('no trunk branch known: the trunk check is left out, not guessed', !/trunkInBranch/.test(none.calls.find((c) => stage(c.label) === 'verify').prompt.split('\n').filter((l) => l.includes('->')).join('\n')))
}

console.log('== override keeps task state off a published branch; trunk stays out of every branch ==')
{
  const promptFor = async (over) => (await runChild({ ...doneStages }, okVerify, over)).calls.find((c) => stage(c.label) === 'verify').prompt
  const pDefault = await promptFor({ mode: 'default', trunkBranch: 'trunk' })
  const pOverride = await promptFor({ mode: 'override', trunkBranch: 'trunk' })
  const lineOf = (p, field) => { const l = p.split('\n').find((x) => new RegExp(`->\\s*${field}\\b`).test(x)); return l ? l.replace(new RegExp(`\\s*->\\s*${field}\\b.*$`), '').trim() : '' }
  let n = 0
  const fixture = () => {
    const R = join(WORK, `tw${n++}`)
    mkdirSync(R)
    const sh = (c) => execSync(c, { cwd: R, encoding: 'utf8', shell: '/bin/bash' })
    sh('git init -q -b trunk . && git config user.email t@t && git config user.name t && mkdir -p .backlog/a .acfwhip && echo s > seed && echo c > .backlog/a/c.md && git add -A && git commit -qm seed')
    const fb = sh('git rev-parse HEAD').trim()
    sh('git checkout -qb worktree/sl')
    const value = (p, field) => {
      const c = lineOf(p, field).replaceAll("'/r/.worktree/sl'", `'${R}'`).replaceAll("'refs/acfw/forkbase/sl'", fb)
      if (!c) return NaN
      let out = ''
      try { out = sh(c) } catch (e) { out = e.stdout || '' }
      return parseInt(out.trim(), 10)
    }
    return { sh, value }
  }
  const trunkAhead = 'git checkout -q trunk && echo more > more.txt && git add -A && git commit -qm "feat: trunk moved" && git checkout -q worktree/sl'
  {
    const { sh, value } = fixture()
    sh('git mv .backlog/a/c.md .backlog/a/d.md && git commit -qm "task: state"')
    check('a task-state commit: not impure in default, where the integrator drops it', value(pDefault, 'impure') === 0)
    check('...impure in override, where the branch itself is published', value(pOverride, 'impure') === 1)
    check('...and neither puts trunk in the branch', value(pDefault, 'trunkInBranch') === 0)
    sh('git checkout -q trunk -- 2>/dev/null; git checkout -q worktree/sl; git checkout --no-overlay $(git rev-list --max-parents=0 HEAD) -- .backlog && git commit -qm "chore: remove task state"')
    check('override: the runbook remedy makes the branch acceptable', value(pOverride, 'impure') === 0)
  }
  {
    const { sh, value } = fixture()
    sh('echo code > code.txt && git add -A && git commit -qm "feat: mine"')
    sh(trunkAhead)
    check('trunk moved on, branch untouched by it: 0', value(pDefault, 'trunkInBranch') === 0)
    sh('git merge -q --no-edit trunk')
    check('a stage merged trunk in: 1', value(pDefault, 'trunkInBranch') === 1)
  }
  {
    const { sh, value } = fixture()
    sh('echo code > code.txt && git add -A && git commit -qm "feat: mine"')
    sh(trunkAhead)
    sh('git reset -q --hard trunk')
    check('a stage reset the branch onto trunk: 1', value(pDefault, 'trunkInBranch') === 1)
    check('...where commits alone would have passed it', value(pDefault, 'commits') === 1)
  }
}

console.log('== the verify commands, against real git ==')
{
  const { calls } = await runChild({ ...doneStages }, okVerify)
  const prompt = calls.find((c) => stage(c.label) === 'verify').prompt
  const cmdFor = (field) => {
    const line = prompt.split('\n').find((l) => new RegExp(`->\\s*${field}\\b`).test(l))
    return line ? line.replace(new RegExp(`\\s*->\\s*${field}\\b.*$`), '').trim() : ''
  }
  const R = join(WORK, 'real')
  const sh = (c) => execSync(c, { cwd: R, encoding: 'utf8', shell: '/bin/bash' })
  mkdirSync(R)
  sh('git init -q -b trunk . && git config user.email t@t && git config user.name t && mkdir -p .backlog/a .acfwhip && echo s > seed && echo c > .backlog/a/c.md && git add -A && git commit -qm seed')
  const fb = sh('git rev-parse HEAD').trim()
  const count = (field) => {
    const c = cmdFor(field).replaceAll("'/r/.worktree/sl'", `'${R}'`).replaceAll("'refs/acfw/forkbase/sl'", fb)
    let out = ''
    try { out = sh(c) } catch (e) { out = e.stdout || '' }   // grep -c exits 1 on a zero count
    return parseInt(out.trim(), 10)
  }
  sh('git mv .backlog/a/c.md .backlog/a/d.md && git commit -qm "task: state only"')
  check('a state-only commit does not count as a commit', count('commits') === 0)
  check('...and is not impure: the integrator drops it', count('impure') === 0)
  sh('echo code > code.txt && git add -A && git commit -qm "feat: code"')
  check('a code commit counts', count('commits') === 1)
  sh('echo x > .acfwhip/x.json && git add -A && git commit -qm "chore: ledger"')
  check('an .acfwhip path is still impure', count('impure') === 1)
  check('...and a ledger-only commit is not code', count('commits') === 1)
}

// ============================ the publish rule ============================
console.log('== the publish rule reaches every worker ==')
{
  const m = text.match(/const NO_PUBLISH = [`'"]([\s\S]*?)[`'"]\n/)
  check('NO_PUBLISH exists', !!m)
  if (m) {
    check('...and names git push', /git push/.test(m[1]))
    check('...and names pull requests', /gh pr create|pull request/.test(m[1]))
  }
  for (const fn of ['specialistPrompt', 'reviewerPrompt', 'directReviewPrompt', 'directPrompt', 'resolverPrompt']) {
    const start = text.indexOf(`function ${fn}(`)
    const next = text.indexOf('\nfunction ', start + 1)
    const src = text.slice(start, next)
    check(`${fn} carries it`, start >= 0 && src.includes('${NO_PUBLISH}'))
  }
  const whippet = readFileSync(join(ROOT, 'content', 'agent-patterns', 'universal', 'whippet-pattern.md'), 'utf8')
  check('the whippet template says so', /git push/.test(whippet))

  const skill = readFileSync(join(ROOT, 'skills', 'go', 'SKILL.md'), 'utf8')
  const override = skill.split('\n').find((l) => l.startsWith('**Override**')) || ''
  check('go/SKILL.md no longer tells the orchestrator to follow a PR instruction', override !== '' && !/follow it/.test(override))
  check('...and states that nothing publishes', /git push|publish/i.test(override))
  const task = readFileSync(join(ROOT, 'skills', 'task', 'SKILL.md'), 'utf8')
  const taskReport = task.slice(task.indexOf('3. When it completes, report the summary it returns'), task.indexOf('When the report has a `review` block'))
  check('/task says so where it reports', /git push/.test(taskReport))
  const retro = readFileSync(join(ROOT, 'skills', 'retro', 'SKILL.md'), 'utf8')
  check('/retro says so', /git push/.test(retro) && /Never publish/.test(retro))
  const legacy = skill.slice(skill.indexOf('Every implementation prompt carries the GOAL line'), skill.indexOf('## Step 4.5: Integrate Newly-Accepted'))
  check('a legacy-loop worker is told too', /git push/.test(legacy))
  const contract = readFileSync(join(ROOT, 'adapters', 'CONTRACT.md'), 'utf8')
  check('the contract says what a snapshot trunkRoot must be', /trunkRoot/.test(contract) && /verbatim/.test(contract.split('\n').find((l) => l.includes('trunkRoot')) || ''))
  const wf = readFileSync(join(ROOT, 'content', 'backlog', 'workflow.md'), 'utf8')
  const unpinned = wf.split('\n').find((l) => l.startsWith('- **Unpinned**')) || ''
  check('workflow.md says the same', unpinned !== '' && /operator|person|never/i.test(unpinned) && !/open a PR per `PR Group:` via `gh pr create` instead of merging locally"\), following/.test(unpinned))
}

rmSync(WORK, { recursive: true, force: true })
console.log(`\nphase25-run-guards: ${PASS} passed, ${FAIL} failed`)
process.exit(FAIL ? 1 : 0)
