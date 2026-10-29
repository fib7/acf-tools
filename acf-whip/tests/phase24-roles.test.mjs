// phase24-roles.test.mjs — role resolution (acf-whip 3.7.0).
//
// A task's role (the store's `agent` field) names an installed agent or a project role skill. /go must
// dispatch an installed agent exactly as before, run anything else on the whippet worker told to load
// the role skill, and never hand the runtime an agentType it does not have. resolveRole is extracted
// from the real <scheduler-pure> block; the wiring around it (dispatch, the child harness, the
// resolver, the bootstrap's frontmatter-only model read) is pinned against the real source.
// The end-to-end behaviour of the same paths runs in phase11-escalation sections 2 and 18.
//
// Run: node acf-whip/tests/phase24-roles.test.mjs

import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const HERE = dirname(fileURLToPath(import.meta.url))
const GO = readFileSync(join(HERE, '..', 'workflows', 'whip-go.workflow.js'), 'utf8')
const TASK = readFileSync(join(HERE, '..', 'workflows', 'whip-task.workflow.js'), 'utf8')

let PASS = 0, FAIL = 0
const ok = (m) => { PASS++; console.log(`  PASS: ${m}`) }
const bad = (m) => { FAIL++; console.log(`  FAIL: ${m}`) }
const check = (m, cond) => (cond ? ok(m) : bad(m))

const start = GO.indexOf('// <scheduler-pure>')
const end = GO.indexOf('// </scheduler-pure>')
if (start < 0 || end < start) { console.error('FATAL: <scheduler-pure> markers not found'); process.exit(1) }
// eslint-disable-next-line no-new-func
const { resolveRole } = new Function('mode', `${GO.slice(start, end)}\nreturn { resolveRole }`)('default')
const W = 'whippet'

// ============================ resolveRole ============================
{
  const r = (role, reg, sk) => resolveRole(role, reg, sk, W)
  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b)

  check('an installed agent is dispatched as itself', eq(r('go-engineer', ['go-engineer', W], []), { agentType: 'go-engineer', skill: '' }))
  check('...even a whip process agent a planner chose (lean-architect)', eq(r('lean-architect', ['lean-architect', W], []), { agentType: 'lean-architect', skill: '' }))
  check('a role that is a skill runs on whippet, told to load it', eq(r('go-engineer', [W], ['go-engineer']), { agentType: W, skill: 'go-engineer' }))
  check('an agent wins a name collision with a skill (a project migrates by deleting the agent)',
    eq(r('go-engineer', ['go-engineer', W], ['go-engineer']), { agentType: 'go-engineer', skill: '' }))
  check('a skill role without whippet runs on the default subagent, still told to load it',
    eq(r('go-engineer', ['quality-reviewer'], ['go-engineer']), { agentType: '', skill: 'go-engineer' }))
  check('an unknown role never becomes an agentType', eq(r('ghost', ['quality-reviewer'], []), { agentType: '', skill: '' }))
  check('...and runs on whippet when it is installed', eq(r('ghost', [W], []), { agentType: W, skill: '' }))
  check('the role "whippet" is the worker with no skill', eq(r(W, [W], []), { agentType: W, skill: '' }))
  check('"none" is no role', eq(r('none', [W], ['none']), { agentType: W, skill: '' }))
  check('an empty or missing role is no role', eq(r('', [W], []), { agentType: W, skill: '' }) && eq(r(undefined, [W], []), { agentType: W, skill: '' }))
  check('a non-array registry or skill list is treated as empty', eq(resolveRole('x', null, undefined, W), { agentType: '', skill: '' }))
}

// ============================ the wiring ============================
{
  check('one roleOf(), over the bootstrap\'s registry and skills, with the whippet worker',
    /function roleOf\(t\) \{ return resolveRole\(t && t\.agent, REGISTRY, SKILLS, WORKER\) \}/.test(GO) && /const WORKER = 'whippet'/.test(GO))
  check('single-agent dispatch takes its agentType from roleOf, never from t.agent directly',
    /const at = roleOf\(d\.t\)\.agentType/.test(GO) && !/baseOpts\.agentType = d\.t\.agent|const at = d\.t\.agent/.test(GO))
  check('the child harness runs its stages as the resolved role', /agentType: roleOf\(t\)\.agentType/.test(GO) && /agentType: ctx\.agentType \|\| ''/.test(GO))
  check('the conflict resolver resolves the integrator\'s choice, or the task\'s role, the same way',
    /r\.resolverAgent \? resolveRole\(r\.resolverAgent, REGISTRY, SKILLS, WORKER\) : roleOf\(t\)/.test(GO)
    && !/const ragent = r\.resolverAgent \|\| t\.agent/.test(GO))
  check('both worker prompts carry the role-skill and plan-goal lines', (GO.match(/\$\{roleLines\(t\)\}/g) || []).length === 2)
  check('the resolver prompt carries the role-skill line of the role the integrator reports (or the task\'s own)',
    /\$\{resolverSkillLine\(t, r\)\}/.test(GO) && /resolveRole\(\(r && r\.resolverAgent\) \|\| \(t && t\.agent\), REGISTRY, SKILLS, WORKER\)/.test(GO))
  check('the role-skill line has a Read fallback for a runtime without the Skill tool',
    /If the Skill tool is unavailable, Read \$\{sq\(`\$\{trunkRoot\}\/\.claude\/skills\/\$\{skill\}\/SKILL\.md`\)\} instead/.test(GO))
  check('the bootstrap lists project role skills', /\.claude\/skills\/\*\/SKILL\.md 2>\/dev\/null \| sed -E/.test(GO) && /SKILLS = Array\.isArray\(boot\.skills\)/.test(GO))
  check('a missing worker is announced, not fatal', /no \$\{WORKER\} agent installed/.test(GO))
  check('/task offers the same roles (agents and skills) and validates against them',
    /const registeredAgents = \[\.\.\.new Set\(\[\.\.\.roleAgents, \.\.\.roleSkills\]\)\]/.test(TASK)
    && /const NON_WORKER_AGENTS = \['task-engineer', 'quality-reviewer', 'retro'\]/.test(TASK)
    && /\.claude\/skills\/\*\/SKILL\.md 2>\/dev\/null/.test(TASK))
}

// ============================ models come from the FRONTMATTER only ============================
// The bootstrap's routing used to read any line starting with `model:`, so a body line documenting a
// model ("model: haiku is too weak for this") could route the agent. Run the real awk on such a file.
{
  const m = GO.match(/m=\$\(awk '([^']+)' "\$f"\)/)
  check('the bootstrap reads models with an awk that stops at the closing fence', !!m)
  if (m) {
    const awk = (txt) => execFileSync('awk', [m[1]], { input: txt, encoding: 'utf8' }).trim()
    check('a frontmatter model is read', awk('---\nname: a\nmodel: sonnet\n---\n# A\n') === 'sonnet')
    check('a body line starting with model: is NOT a declaration', awk('---\nname: a\n---\n# A\nmodel: haiku is too weak\n') === '')
    check('a file with no frontmatter declares nothing', awk('# A\nmodel: opus\n') === '')
    check('the first frontmatter model wins', awk('---\nmodel: opus\nmodel: haiku\n---\n') === 'opus')
  }
}

console.log(`\nphase24-roles: ${PASS} passed, ${FAIL} failed`)
process.exit(FAIL === 0 ? 0 : 1)
