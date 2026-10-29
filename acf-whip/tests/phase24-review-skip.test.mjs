// phase24-review-skip.test.mjs — one review per accepted diff (acf-whip 3.7.0).
//
// The child harness's adversarial stage is a fresh-context quality-reviewer reading the diff against
// the Acceptance Criteria. /go may skip its own review only when that stage accepted EXACTLY the commit
// the harness reports, after the gates passed on it. This suite runs the REAL scaffolded impl harness
// (as phase10 does) to prove what it reports, and the real harnessAcceptHolds from the pure block to
// prove what /go accepts. The parent-side flow (token probe, the note, the counter, every non-skip
// case) runs end to end in phase11-escalation section 17.
//
// Run: node acf-whip/tests/phase24-review-skip.test.mjs

import { readFileSync, mkdtempSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'

const HERE = dirname(fileURLToPath(import.meta.url))
const GO = readFileSync(join(HERE, '..', 'workflows', 'whip-go.workflow.js'), 'utf8')
const SCAFFOLD = join(HERE, '..', 'skills', 'lib', 'bin', 'acfw-child-scaffold')

let PASS = 0, FAIL = 0
const ok = (m) => { PASS++; console.log(`  PASS: ${m}`) }
const bad = (m) => { FAIL++; console.log(`  FAIL: ${m}`) }
const check = (m, cond) => (cond ? ok(m) : bad(m))

// ============================ harnessAcceptHolds ============================
{
  const start = GO.indexOf('// <scheduler-pure>'), end = GO.indexOf('// </scheduler-pure>')
  // eslint-disable-next-line no-new-func
  const { harnessAcceptHolds: h } = new Function('mode', `${GO.slice(start, end)}\nreturn { harnessAcceptHolds }`)('default')
  const S = 'a1b2c3d4e5f6'
  check('accept of the reported commit holds', h({ reviewVerdict: 'accept', reviewedSha: S, commitSha: S }) === true)
  check('...whitespace around a sha does not matter', h({ reviewVerdict: 'accept', reviewedSha: ` ${S}\n`, commitSha: S }) === true)
  check('a commit after the review does not hold', h({ reviewVerdict: 'accept', reviewedSha: S, commitSha: 'ffffffffffff' }) === false)
  check('a reject never holds', h({ reviewVerdict: 'reject', reviewedSha: S, commitSha: S }) === false)
  check('no verdict never holds', h({ reviewedSha: S, commitSha: S }) === false)
  check('a placeholder sha never holds', h({ reviewVerdict: 'accept', reviewedSha: 'n/a', commitSha: 'n/a' }) === false)
  check('a short or non-hex sha never holds', h({ reviewVerdict: 'accept', reviewedSha: 'abc', commitSha: 'abc' }) === false
    && h({ reviewVerdict: 'accept', reviewedSha: 'HEAD', commitSha: 'HEAD' }) === false)
  check('null and non-objects never hold', h(null) === false && h('accept') === false && h(undefined) === false)
}

// ============================ what the real harness reports ============================
const WORK = mkdtempSync(join(tmpdir(), 'acfw-p24rs-'))
// Two production shapes: /go passes --gate when the project configures ACFW_GATE_CMD, and nothing when
// it does not (the gate stage then picks the checks itself, which is not evidence enough to skip a review).
function scaffoldImpl(gate) {
  const p = join(WORK, `impl-${gate ? 'gated' : 'nogate'}.workflow.js`)
  execFileSync('bash', [SCAFFOLD, p, '--kind', 'impl', '--stem', 'default', '--meta-name', 'whip-impl', ...(gate ? ['--gate', gate] : [])], { encoding: 'utf8' })
  return readFileSync(p, 'utf8')
}
const SRC = scaffoldImpl('make test')
const SRC_NOGATE = scaffoldImpl('')

check('the scaffolded harness fills the workflow meta (the runtime refuses a nameless script)',
  /^ {2}name: 'whip-impl',$/m.test(SRC) && /^ {2}description: 'acf-whip impl harness/m.test(SRC))

const HEAD = '0123456789abcdef0123456789abcdef01234567'
async function runHarness({ gates, verdicts, registry, verifySha, src, prior, implement }) {
  const calls = []
  let gi = 0, vi = 0
  const agent = async (prompt, opts) => {
    const label = (opts && opts.label) || ''
    calls.push({ label, opts })
    const key = label.replace(/^default:/, '').replace(/:retry$/, '')
    if (key === 'checkout') return { exitCode: 0, worktreePath: '/r/.worktree/s' }
    if (key === 'implement') return implement || { transition: 'completed', notes: 'done' }
    if (/^gate#/.test(key)) return gates[gi++] || { passed: true, failingOutput: '' }
    if (/^gate-fix#/.test(key)) return { ok: true, summary: 'fixed' }
    if (key === 'adversarial') return verdicts[vi++]
    if (key === 'adversarial-fix') return { ok: true, summary: 'addressed' }
    if (key === 'verify') return { commits: 1, dirty: 0, headSha: verifySha || HEAD, impure: 0 }
    throw new Error(`unmocked stage ${label}`)
  }
  const parallel = (thunks) => Promise.all(thunks.map((f) => Promise.resolve().then(f).catch(() => null)))
  const args = {
    stem: 'default', slug: 's', branch: 'worktree/s', forkbaseRef: 'refs/acfw/forkbase/s', taskPath: '/r/.backlog/in-progress/t.md',
    ledgerDir: '/r/.acfwhip/run/child/t/a0-b0/impl', ledgerBin: '/p/acfw-child-ledger', runLock: '/r/.backlog/.acfw-run.json',
    basePrompt: 'BASE', resultSchema: { type: 'object' }, lensSchema: { type: 'object' }, shellModel: 'haiku', agentBudget: 12, fanoutMax: 2,
    registry: registry || ['whippet', 'quality-reviewer'], agentType: 'whippet', git: { commits: [], dirty: [], worktree: '' },
    trunkRoot: '/r', cleanCheckout: '/p/clean-checkout.sh', priorStages: prior || {}, conflictedFiles: '', resolverWorktree: '',
  }
  // eslint-disable-next-line no-new-func
  const fn = new Function('agent', 'parallel', 'pipeline', 'phase', 'log', 'args', 'budget', 'workflow',
    `return (async () => {\n${(src || SRC).replace(/^export const meta/m, 'const meta')}\n})()`)
  const out = await fn(agent, parallel, async () => { throw new Error('no pipeline') }, () => {}, () => {}, args, undefined, async () => { throw new Error('no nesting') })
  return { out, calls }
}

const PASSG = { passed: true, failingOutput: '', headSha: HEAD }, FAILG = { passed: false, failingOutput: 'boom', headSha: HEAD }
{
  const { out, calls } = await runHarness({ gates: [PASSG], verdicts: [{ verdict: 'accept', findings: '', headSha: HEAD }] })
  check('green gates + accept: the harness reports the verdict', out.reviewVerdict === 'accept')
  check('...and the commit it reviewed, which is the commit it returns', out.reviewedSha === HEAD && out.commitSha === HEAD)
  check('...so /go may skip its own review', out.transition === 'completed')
  const adv = calls.find((c) => /:adversarial$/.test(c.label))
  check('the adversarial stage runs as quality-reviewer and must report the head it read',
    !!adv && adv.opts.agentType === 'quality-reviewer' && adv.opts.schema.required.includes('headSha'))
}
{
  const { out } = await runHarness({ gates: [PASSG], verdicts: [{ verdict: 'reject', findings: 'x.go:1', headSha: HEAD }] })
  check('a reject, then a fix: no verdict is reported (the fixed head was never reviewed)', !out.reviewVerdict && !out.reviewedSha)
}
{
  const { out } = await runHarness({ gates: [FAILG, FAILG], verdicts: [{ verdict: 'accept', findings: '', headSha: HEAD }] })
  check('gates still failing after the last fix: an accept is NOT reported (that head never passed the gates)', !out.reviewVerdict)
}
{
  const { out } = await runHarness({ gates: [FAILG, PASSG], verdicts: [{ verdict: 'accept', findings: '', headSha: HEAD }] })
  check('a fix that turned the gates green, then an accept: reported', out.reviewVerdict === 'accept' && out.reviewedSha === HEAD)
}
{
  const { out } = await runHarness({ gates: [PASSG], verdicts: [{ verdict: 'accept', findings: '', headSha: HEAD }], registry: ['whippet'] })
  check('no quality-reviewer installed: the accept came from a default subagent, so it is not reported', !out.reviewVerdict)
}
{
  const { out, calls } = await runHarness({ gates: [PASSG], verdicts: [{ verdict: 'accept', findings: '', headSha: HEAD }], src: SRC_NOGATE })
  check('no configured gate (the shell agent picked the checks): an accept is NOT reported', !out.reviewVerdict && out.transition === 'completed')
  const gate = calls.find((c) => /:gate#0$/.test(c.label))
  check('...and that gate stage must still report the head it ran on', !!gate && gate.opts.schema.required.includes('headSha'))
}
{
  const other = 'abcdefabcdefabcdefabcdefabcdefabcdefabcd'
  const { out } = await runHarness({ gates: [{ passed: true, failingOutput: '', headSha: other }], verdicts: [{ verdict: 'accept', findings: '', headSha: HEAD }] })
  check('gates passed on a different commit than the one reviewed: NOT reported', !out.reviewVerdict)
}
{
  // A gate result replayed from a ledger written before 3.7.0 (no headSha) proves nothing about the head.
  const prior = { 'gate#0': { status: 'ok', result: { passed: true, failingOutput: '' } } }
  const { out } = await runHarness({ gates: [], verdicts: [{ verdict: 'accept', findings: '', headSha: HEAD }], prior })
  check('a replayed gate result with no head: NOT reported', !out.reviewVerdict && out.transition === 'completed')
}
{
  // The implementation is on the branch (its ACFW-Stage trailer proves it) but its ledger line was lost:
  // the scout replays it as {__fromTrailer:true}. That must continue to the gates, not end as 'none'.
  const prior = { implement: { status: 'ok', result: { __fromTrailer: true } } }
  const { out, calls } = await runHarness({ gates: [PASSG], verdicts: [{ verdict: 'accept', findings: '', headSha: HEAD }], prior })
  check('an implementation known only from its trailer continues to gates and verify', out.transition === 'completed' && calls.some((c) => /:verify$/.test(c.label)))
  check('...without re-running the implementer', !calls.some((c) => /:implement$/.test(c.label)))
}
{
  const { out } = await runHarness({ gates: [PASSG], verdicts: [{ verdict: 'accept', findings: '', headSha: HEAD }], verifySha: 'feedfacefeedfacefeedfacefeedfacefeedface' })
  check('a verify-stage commit after the accept: reported, but the shas differ so /go reviews',
    out.reviewedSha === HEAD && out.commitSha !== HEAD)
}

console.log(`\nphase24-review-skip: ${PASS} passed, ${FAIL} failed`)
process.exit(FAIL === 0 ? 0 : 1)
