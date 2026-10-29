#!/usr/bin/env bash
# phase24-migrate-agents.test.sh — verifies /whip-add-skills --migrate (acf-whip 3.7.0):
#   - a specialist agent becomes .claude/skills/<name>/SKILL.md with name/description/user-invocable,
#     its body kept verbatim, and the agent file is deleted (nothing committed)
#   - quoted and folded (>) descriptions survive; a missing one gets a default
#   - whip's process agents (universal patterns, whippet) and workflow-architect are never converted
#   - an existing skill is never overwritten, and the agent is then left in place
#   - --dry-run changes nothing; a second run is a no-op (idempotent); named agents limit the run
#   - the doctor accepts a role that names the migrated skill (no unknown-agent finding)
# Run: bash acf-whip/tests/phase24-migrate-agents.test.sh

set -u
ACF_WHIP="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MIGRATE="$ACF_WHIP/skills/whip-add-skills/bin/migrate-agents.sh"
DOCTOR="$ACF_WHIP/skills/whip-doctor/bin/doctor.sh"

PASS=0 FAIL=0
ok(){ PASS=$((PASS+1)); echo "  PASS: $1"; }
bad(){ FAIL=$((FAIL+1)); echo "  FAIL: $1"; }
check(){ if eval "$2"; then ok "$1"; else bad "$1 [cond: $2]"; fi; }

WORK=$(mktemp -d "${TMPDIR:-/tmp}/acfw-p24mig.XXXXXX"); trap 'rm -rf "$WORK"' EXIT
REPO="$WORK/repo"; git init -q -b trunk "$REPO"; cd "$REPO"
git config user.email t@t; git config user.name t
mkdir -p .claude/agents
cat > .claude/agents/go-engineer.md <<'EOF'
---
name: go-engineer
description: "Backend implementation specialist for Go services: APIs and persistence"
model: sonnet
color: blue
---

# Go Backend Engineer

Read docs/agents/go-engineer.md first.
EOF
cat > .claude/agents/react-engineer.md <<'EOF'
---
name: react-engineer
description: >
  Frontend specialist for React,
  components and state.
model: sonnet
---
# React Engineer
Body line.
EOF
printf -- '---\nname: bare\n---\n# Bare agent\n' > .claude/agents/bare.md
printf -- '---\nname: docs-writer\ndescription: the project writes release notes with it\n---\n# Docs writer\n' > .claude/agents/docs-writer.md
for a in quality-reviewer task-engineer whippet workflow-architect; do printf -- '---\nname: %s\n---\n# %s\n' "$a" "$a" > ".claude/agents/$a.md"; done
mkdir -p .claude/skills/devops && echo "# existing devops skill" > .claude/skills/devops/SKILL.md
printf -- '---\nname: devops\n---\n# devops agent\n' > .claude/agents/devops.md
printf -- '---\nname: broken-engineer\ndescription: never closed\n# body that looks like frontmatter\n' > .claude/agents/broken-engineer.md
git add -A; git commit -qm seed
printf -- '---\nname: draft-engineer\n---\n# not committed yet\n' > .claude/agents/draft-engineer.md

echo "== --dry-run changes nothing"
out=$(bash "$MIGRATE" --repo "$REPO" --dry-run)
check "dry run reports go-engineer" 'printf "%s\n" "$out" | grep -q "^MIGRATED|go-engineer|"'
check "dry run wrote no skill" '[ ! -e .claude/skills/go-engineer ]'
check "dry run kept the agent" '[ -f .claude/agents/go-engineer.md ]'

echo "== named agents limit the run"
out=$(bash "$MIGRATE" --repo "$REPO" bare)
check "only bare migrated" 'printf "%s\n" "$out" | grep -q "^MIGRATE|migrated=1|skipped=0$"'
check "go-engineer untouched" '[ -f .claude/agents/go-engineer.md ] && [ ! -e .claude/skills/go-engineer ]'
check "missing description gets a default" 'grep -q "^description: \"Conventions and quality gates for bare work" .claude/skills/bare/SKILL.md'

echo "== full run"
out=$(bash "$MIGRATE" --repo "$REPO")
printf '%s\n' "$out" | sed 's/^/    /'
check "summary counts 2 migrated, 4 skipped" 'printf "%s\n" "$out" | grep -q "^MIGRATE|migrated=2|skipped=4$"'
check "an untracked agent is never converted (its deletion could not be undone)" '[ -f .claude/agents/draft-engineer.md ] && [ ! -e .claude/skills/draft-engineer ] && printf "%s\n" "$out" | grep -q "^SKIPPED|draft-engineer|.*not tracked by git"'
check "an agent whose frontmatter never closes is left alone" '[ -f .claude/agents/broken-engineer.md ] && [ ! -e .claude/skills/broken-engineer ] && printf "%s\n" "$out" | grep -q "^SKIPPED|broken-engineer|.*no closing ---"'
check "an agent not named like a whip specialist is left alone by default" '[ -f .claude/agents/docs-writer.md ] && [ ! -e .claude/skills/docs-writer ]'
check "...and the skip says how to convert it anyway" 'printf "%s\n" "$out" | grep -q "^SKIPPED|docs-writer|not named like an acf-whip specialist"'
S=.claude/skills/go-engineer/SKILL.md
check "skill written" '[ -f "$S" ]'
check "frontmatter opens the file" '[ "$(head -1 "$S")" = "---" ]'
check "name kept" 'grep -qx "name: go-engineer" "$S"'
check "quoted description unwrapped and re-quoted" 'grep -qx "description: \"Backend implementation specialist for Go services: APIs and persistence\"" "$S"'
check "user-invocable: false" 'grep -qx "user-invocable: false" "$S"'
check "model and color dropped" '! grep -qE "^(model|color):" "$S"'
check "body kept verbatim" 'grep -qx "Read docs/agents/go-engineer.md first." "$S" && grep -qx "# Go Backend Engineer" "$S"'
check "agent file deleted" '[ ! -e .claude/agents/go-engineer.md ]'
check "folded description joined" 'grep -qx "description: \"Frontend specialist for React, components and state.\"" .claude/skills/react-engineer/SKILL.md'
for a in quality-reviewer task-engineer whippet workflow-architect; do
  check "process agent $a not converted" '[ -f .claude/agents/'"$a"'.md ] && [ ! -e .claude/skills/'"$a"' ]'
done
check "existing skill not overwritten" '[ "$(cat .claude/skills/devops/SKILL.md)" = "# existing devops skill" ]'
check "agent left in place beside an existing skill" '[ -f .claude/agents/devops.md ]'
check "skip names the reason" 'printf "%s\n" "$out" | grep -q "^SKIPPED|devops|.*already exists"'
check "nothing committed" '[ "$(git rev-list --count HEAD)" = 1 ]'
check "deletion left in the working tree" 'git status --porcelain | grep -q "^ D .claude/agents/go-engineer.md"'

echo "== idempotent"
out=$(bash "$MIGRATE" --repo "$REPO")
check "second run migrates nothing" 'printf "%s\n" "$out" | grep -q "^MIGRATE|migrated=0|skipped=4$"'
out=$(bash "$MIGRATE" --repo "$REPO" docs-writer)
check "naming an agent converts it whatever its name" 'printf "%s\n" "$out" | grep -q "^MIGRATED|docs-writer|" && [ -f .claude/skills/docs-writer/SKILL.md ]'

echo "== doctor accepts a skill role"
mkdir -p .backlog/{pending,in-progress,completed,in-review,blocked,rejected,accepted}
cat > .backlog/pending/api-001-x.md <<'EOF'
# Task: api-001-x

- **ID**: api-001-x
- **Status**: pending
- **Assigned Agent**: go-engineer
- **Worktree**: api
- **Dependencies**: none
- **Rejection Count**: 0
EOF
cat > .backlog/pending/api-002-y.md <<'EOF'
# Task: api-002-y

- **ID**: api-002-y
- **Status**: pending
- **Assigned Agent**: ghost-engineer
- **Worktree**: api
- **Dependencies**: none
- **Rejection Count**: 0
EOF
git add -A; git commit -qm tasks
dout=$(ACFW_TRUNK_ROOT="$REPO" ACFW_TRUNK_BRANCH=trunk bash "$DOCTOR" 2>&1 || true)
check "skill role passes" '! printf "%s\n" "$dout" | grep -q "unknown-agent|api-001-x"'
check "unknown role still FATAL" 'printf "%s\n" "$dout" | grep -q "^FATAL|unknown-agent|api-002-y|"'
check "unknown-role message names both places" 'printf "%s\n" "$dout" | grep -q "no role skill (.claude/skills/ghost-engineer/SKILL.md)"'
check "orphaned workflow-architect advised" 'printf "%s\n" "$dout" | grep -q "^WARN|unused-agent|(repo)|"'
rm .claude/agents/whippet.md
dout=$(ACFW_TRUNK_ROOT="$REPO" ACFW_TRUNK_BRANCH=trunk bash "$DOCTOR" 2>&1 || true)
check "missing whippet advised" 'printf "%s\n" "$dout" | grep -q "^WARN|worker-not-installed|(repo)|"'

echo
echo "phase24-migrate-agents: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
