// phase24-resolve-probe.test.mjs — the resolve harness against a REAL conflict (acf-whip 3.7.0).
//
// Found by the 3.7.0 live run with two tasks editing one line. The resolve harness's locked
// verify-resolve probe required CHERRY_PICK_HEAD, which a conflicting `git cherry-pick --no-commit`
// (the integrator's only pick) never creates. So the probe could not pass: every harness resolution
// reported "not resolved", skipped --post-resolver, and the conflict was resolved again by the
// single-agent resolver on the next pass. The probe now checks HEAD == ORIG_HEAD (nobody committed
// behind the integrator's back).
//
// This suite builds the conflict with the REAL integrator, runs the REAL scaffolded resolve harness,
// and executes every command its verify-resolve stage sends (the shell-tier agent's whole job is to run
// them and copy the output), so the probe is judged against git, not against a mock's opinion.
//
// Run: node acf-whip/tests/phase24-resolve-probe.test.mjs

import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')
const SCAFFOLD = join(ROOT, 'skills', 'lib', 'bin', 'acfw-child-scaffold')
const INTEG = join(ROOT, 'skills', 'integrate-lpcas', 'bin', 'integrate-lpcas.sh')

let PASS = 0, FAIL = 0
const ok = (m) => { PASS++; console.log(`  PASS: ${m}`) }
const bad = (m) => { FAIL++; console.log(`  FAIL: ${m}`) }
const check = (m, cond) => (cond ? ok(m) : bad(m))
const sh = (cmd, cwd, env) => spawnSync('bash', ['-c', cmd], { cwd, env: { ...process.env, ...(env || {}) }, encoding: 'utf8' })

// ---- a repo where two tasks on different slugs changed the same line; the first is on trunk ----
function conflictRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'acfw-p24rp-'))
  const repo = join(dir, 'repo')
  const r = sh(`set -e
    git init -q -b trunk '${repo}'; cd '${repo}'; git config user.email t@t; git config user.name t
    printf 'def mul(a, b):\\n    return a * b\\n' > calc.py
    printf '.worktree/\\n.acfwhip/run/\\n' > .gitignore
    mkdir -p .backlog/accepted
    for k in one two; do
      printf -- '# Task: %s\\n\\n- **ID**: feature-00%s\\n- **Status**: accepted\\n- **Assigned Agent**: python-engineer\\n- **Worktree**: s-%s\\n- **Dependencies**: none\\n' "$k" "$k" "$k" > ".backlog/accepted/feature-$k.md"
    done
    git add -A; git commit -qm seed
    git update-ref refs/acfw/forkbase/s-one HEAD; git update-ref refs/acfw/forkbase/s-two HEAD
    git checkout -qb worktree/s-one; printf 'def mul(a, b):\\n    """Multiply a by b."""\\n    return a * b\\n' > calc.py; git commit -qam doc
    git checkout -q trunk; git checkout -qb worktree/s-two; printf 'def mul(a: float, b: float) -> float:\\n    return a * b\\n' > calc.py; git commit -qam typed
    git checkout -q trunk`, dir)
  if (r.status !== 0) throw new Error(`setup failed: ${r.stderr}`)
  const env = { ACFW_TRUNK_ROOT: repo, ACFW_TRUNK_BRANCH: 'trunk', ACFW_STORE: 'files', ACFW_INTEGRATION_MODE: 'default' }
  const first = sh(`bash '${INTEG}' '${repo}/.backlog/accepted/feature-one.md'`, repo, env)
  if (first.status !== 0) throw new Error(`first integrate failed: ${first.stdout}${first.stderr}`)
  const second = sh(`bash '${INTEG}' '${repo}/.backlog/accepted/feature-two.md'`, repo, env)
  const wt = ((second.stdout || '').match(/^worktree: (.+)$/m) || [])[1] || ''
  return { repo, env, second, wt }
}

// ---- run the real scaffolded resolve harness; its shell stages are executed for real ----
const p = join(mkdtempSync(join(tmpdir(), 'acfw-p24rp-h-')), 'resolve.workflow.js')
execFileSync('bash', [SCAFFOLD, p, '--kind', 'resolve', '--stem', 'default', '--meta-name', 'whip-resolve'], { encoding: 'utf8' })
const SRC = readFileSync(p, 'utf8').replace(/^export const meta/m, 'const meta')

async function runResolve(wt, resolver) {
  const calls = []
  const agent = async (prompt, opts) => {
    const label = (opts && opts.label) || ''
    calls.push({ label, opts })
    if (/:resolve$/.test(label)) return resolver(wt)
    if (/:verify-resolve$/.test(label)) {
      // Exactly what the shell-tier agent does: run each listed command, copy its output to the field.
      const out = {}
      for (const m of prompt.matchAll(/^\s{2}(.+?)\s+-> (\w+)/gm)) {
        const v = sh(m[1], wt).stdout.trim()
        const t = opts.schema.properties[m[2]].type
        out[m[2]] = t === 'boolean' ? v === 'true' : Number(v)
      }
      return out
    }
    throw new Error(`unmocked stage ${label}`)
  }
  const parallel = (thunks) => Promise.all(thunks.map((f) => Promise.resolve().then(f).catch(() => null)))
  const args = {
    stem: 'feature-two', slug: 's-two', branch: 'worktree/s-two', forkbaseRef: 'refs/acfw/forkbase/s-two', taskPath: '/x.md',
    ledgerDir: '/tmp/l', ledgerBin: '/p/l', runLock: '/tmp/lock', basePrompt: 'BASE', resultSchema: { type: 'object' }, lensSchema: { type: 'object' },
    shellModel: 'haiku', agentBudget: 6, fanoutMax: 1, registry: ['python-engineer'], agentType: 'python-engineer',
    git: { commits: [], dirty: [], worktree: '' }, trunkRoot: '/r', cleanCheckout: '/p/cc', priorStages: {}, conflictedFiles: 'calc.py', resolverWorktree: wt,
  }
  // eslint-disable-next-line no-new-func
  const fn = new Function('agent', 'parallel', 'pipeline', 'phase', 'log', 'args', 'budget', 'workflow', `return (async () => {\n${SRC}\n})()`)
  const out = await fn(agent, parallel, async () => { throw new Error('no') }, () => {}, () => {}, args, undefined, async () => { throw new Error('no') })
  return { out, calls }
}
const MERGED = 'def mul(a: float, b: float) -> float:\n    """Multiply a by b."""\n    return a * b\n'
const goodResolver = (wt) => { writeFileSync(join(wt, 'calc.py'), MERGED); sh('git add calc.py', wt); return { staged: 1 } }

// ============================ a correct resolution passes the probe ============================
{
  const { repo, env, second, wt } = conflictRepo()
  check('the second integration stops on a real conflict (exit 7) with a worktree', second.status === 7 && !!wt)
  check('...and, as git does for a conflicting --no-commit pick, there is NO CHERRY_PICK_HEAD',
    sh('git rev-parse --verify -q CHERRY_PICK_HEAD', wt).status !== 0)
  check('the integrator set ORIG_HEAD to the trunk tip it started from (not left to git)',
    sh('git rev-parse --verify -q ORIG_HEAD', wt).stdout.trim() === sh('git rev-parse trunk', repo).stdout.trim())
  const { out, calls } = await runResolve(wt, goodResolver)
  check('one resolver stage ran, as the task\'s resolved role', calls.filter((c) => /:resolve$/.test(c.label)).length === 1
    && calls.find((c) => /:resolve$/.test(c.label)).opts.agentType === 'python-engineer')
  check('the probe accepts a correct resolution (resolved: true)', out.resolved === true && out.staged === 1)
  const post = sh(`bash '${INTEG}' --post-resolver '${repo}/.backlog/accepted/feature-two.md'`, repo, env)
  check('--post-resolver then lands it', post.status === 0 && /ACFW-INTEGRATE: integrated key=feature-two/.test(post.stdout))
  check('...with both changes on trunk', /float/.test(sh('git show trunk:calc.py', repo).stdout) && /Multiply a by b/.test(sh('git show trunk:calc.py', repo).stdout))
}

// ============================ a resolver that commits behind the integrator fails it ============
{
  const { wt } = conflictRepo()
  const { out } = await runResolve(wt, (w) => { goodResolver(w); sh('git commit -qm "resolver committed (forbidden)"', w); return { staged: 1 } })
  check('a resolver commit moves HEAD off ORIG_HEAD and the probe refuses it', out.resolved === false && /headUnmoved=false/.test(out.notes))
}

// ============================ a resolver that leaves the conflict fails it ======================
{
  const { wt } = conflictRepo()
  const { out } = await runResolve(wt, () => ({ staged: 0 }))
  check('unresolved paths fail the probe', out.resolved === false && /unmerged=1/.test(out.notes))
}

console.log(`\nphase24-resolve-probe: ${PASS} passed, ${FAIL} failed`)
process.exit(FAIL === 0 ? 0 : 1)
