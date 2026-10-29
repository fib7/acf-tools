#!/usr/bin/env bash
# phase24-evidence-fields.test.sh — a task's metadata is its FIRST labelled line (acf-whip 3.7.0).
#
# Found by the 3.7.0 live smoke run. A worker wrote its evidence into the task file, as it is told to,
# and the evidence repeated a metadata label: "- **Worktree**: `.worktree/add-fn` on branch
# `worktree/add-fn`". Two readers did not take the first match:
#   - integrate-lpcas.sh concatenated every Worktree line into one slug no branch had, published no
#     candidate, and exited 4 ("no candidate", read as a historical task);
#   - the scanner's batched accepted-task awk let the LAST line win, so the task read as branchless and
#     counted terminal, and /go reported the run complete with the work never integrated.
# Every other reader (field() with head -1, clean-checkout's grep -m1) already took the first line.
# Run: bash acf-whip/tests/phase24-evidence-fields.test.sh

set -u
ACF_WHIP="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SCAN="$ACF_WHIP/skills/go/bin/scan-backlog.sh"
INTEG="$ACF_WHIP/skills/integrate-lpcas/bin/integrate-lpcas.sh"

PASS=0 FAIL=0
ok(){ PASS=$((PASS+1)); echo "  PASS: $1"; }
bad(){ FAIL=$((FAIL+1)); echo "  FAIL: $1"; }
check(){ if eval "$2"; then ok "$1"; else bad "$1 [cond: $2]"; fi; }

WORK=$(mktemp -d "${TMPDIR:-/tmp}/acfw-p24ev.XXXXXX"); trap 'rm -rf "$WORK"' EXIT
REPO="$WORK/repo"; git init -q -b trunk "$REPO"; cd "$REPO"
git config user.email t@t; git config user.name t
printf 'def mul(a, b):\n    return a * b\n' > calc.py
printf '.worktree/\n.acfwhip/run/\n' > .gitignore
mkdir -p .backlog/{pending,in-progress,completed,in-review,blocked,rejected,accepted,draft,archive}
cat > .backlog/accepted/feature-001-add.md <<'EOF'
# Task: add()

## Metadata

- **ID**: feature-001-add
- **Status**: accepted
- **Assigned Agent**: python-engineer
- **Worktree**: add-fn
- **Dependencies**: none
- **Integrated-At**:
- **Rejection Count**: 0

## Evidence of Completion

- **ID**: see the commit below
- **Worktree**: `.worktree/add-fn` on branch `worktree/add-fn`
- **Integrated-At**: not yet (the orchestrator integrates)
- **Commit**: abc (feat: add add())
EOF
git add -A; git commit -qm seed
git update-ref refs/acfw/forkbase/add-fn HEAD
git checkout -qb worktree/add-fn
printf 'def add(a, b):\n    return a + b\n\n\ndef mul(a, b):\n    return a * b\n' > calc.py
git commit -qam "feat: add add()"
git checkout -q trunk
export ACFW_TRUNK_ROOT="$REPO" ACFW_TRUNK_BRANCH=trunk ACFW_STORE=files ACFW_INTEGRATION_MODE=default

echo "== the scanner reads the first labelled line"
snap=$(bash "$SCAN" --digest 2>/dev/null)
check "the accepted task stays in the scheduling view" 'printf "%s" "$snap" | jq -e ".tasks[] | select(.stem==\"feature-001-add\")" >/dev/null'
check "...with its real slug" '[ "$(printf "%s" "$snap" | jq -r ".tasks[] | select(.stem==\"feature-001-add\") | .slug")" = add-fn ]'
check "...and its branch seen" '[ "$(printf "%s" "$snap" | jq -r ".tasks[] | select(.stem==\"feature-001-add\") | .hasWorktreeBranch")" = true ]'
check "an unintegrated task with a live branch is NOT terminal" '[ "$(printf "%s" "$snap" | jq -r ".counts.runtimeTerminalDefault")" = 0 ]'

echo "== the doctor reads the first labelled line"
DOCTOR="$ACF_WHIP/skills/whip-doctor/bin/doctor.sh"
# Already dispatched (in-progress) ahead of its cross-slug dependency: that is the state the gate flags.
cat > .backlog/in-progress/feature-002-user.md <<'EOF2'
# Task: use add()

- **ID**: feature-002-user
- **Status**: in-progress
- **Assigned Agent**: python-engineer
- **Worktree**: user-fn
- **Dependencies**: feature-001-add
- **Rejection Count**: 0
EOF2
mkdir -p .claude/skills/python-engineer && printf -- '---\nname: python-engineer\ndescription: x\n---\n' > .claude/skills/python-engineer/SKILL.md
git add -A; git commit -qm "dependent task"
dout=$(bash "$DOCTOR" --quiet --active-only 2>&1 || true)
check "an un-integrated cross-slug dependency is still seen as un-integrated (evidence says Integrated-At: not yet)" 'printf "%s\n" "$dout" | grep -q "cross-slug-dep-not-integrated|feature-002-user"'
check "...and the evidence ID line raises no duplicate-id" '! printf "%s\n" "$dout" | grep -q "duplicate-id"'

echo "== the integrator reads the first labelled line"
out=$(bash "$INTEG" "$REPO/.backlog/accepted/feature-001-add.md" 2>&1); rc=$?
check "it integrates (exit 0), not 'no candidate' (exit 4)" '[ "$rc" = 0 ] && printf "%s" "$out" | grep -q "ACFW-INTEGRATE: integrated key=feature-001-add"'
check "the candidate was published from worktree/add-fn" 'git rev-parse --verify -q refs/acfw/patch/feature-001-add >/dev/null'
check "the code is on trunk" 'git show trunk:calc.py | grep -q "def add"'
check "the ledger marker is on trunk" 'git ls-tree -r --name-only trunk .acfwhip/integrated | grep -q "feature-001-add.json"'

echo
echo "phase24-evidence-fields: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
