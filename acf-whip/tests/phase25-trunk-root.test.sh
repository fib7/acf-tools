#!/usr/bin/env bash
# phase25-trunk-root.test.sh — the trunk root is never a task worktree (3.7.1).
#
# The defect, from a 3.7.0 field report: nearly every script resolved its root as
# ${ACFW_TRUNK_ROOT:-$(git rev-parse --show-toplevel)}. The workflow's ENV is a line of prose at the top
# of a prompt, and shell state does not survive between Bash calls, so an agent can reach acfw-store
# with no env at all. At the root that is harmless, which is why nobody saw it. From inside a task
# worktree the same fallback named the worktree as trunk: the scanner reported it as trunkRoot, every
# state move landed in the worktree's tracked .backlog copy and committed on worktree/<slug>, the root
# card stayed in-progress, and clean-checkout looked for its own branch under itself and exited 2.
#
# The rule these tests pin: cwd is a location, env is a claim. A cwd in a task worktree resolves to the
# root that owns it. An explicit root naming a task worktree is refused, because the caller has already
# built absolute paths from it.
#
# Run: bash acf-whip/tests/phase25-trunk-root.test.sh

set -u
unset ACFW_TRUNK_ROOT ACFW_TRUNK_BRANCH ACFW_STORE ACFW_WORKTREE_DIR ACFW_BRANCH_PREFIX ACFW_INTEGRATION_MODE

ACF_WHIP="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LIB="$ACF_WHIP/skills/lib/acfw-git.sh"
STORE="$ACF_WHIP/skills/lib/bin/acfw-store"
CC="$ACF_WHIP/skills/clean-checkout-before-task/bin/clean-checkout.sh"
AT="$ACF_WHIP/skills/go/bin/apply-transition.sh"
SCAN="$ACF_WHIP/skills/go/bin/scan-backlog.sh"
DOCTOR="$ACF_WHIP/skills/whip-doctor/bin/doctor.sh"
MOVE="$ACF_WHIP/skills/whip-move/bin/whip-move.sh"

PASS=0 FAIL=0
ok()  { PASS=$((PASS+1)); echo "  PASS: $1"; }
bad() { FAIL=$((FAIL+1)); echo "  FAIL: $1"; }
check() { if eval "$2"; then ok "$1"; else bad "$1 [cond: $2]"; fi; }

WORK=$(mktemp -d "${TMPDIR:-/tmp}/acfw-p25.XXXXXX"); trap 'rm -rf "$WORK"' EXIT
WORK=$(cd "$WORK" && pwd -P)   # git reports physical paths; macOS TMPDIR runs through a symlink

mktask() { # <repo> <folder> <stem> <slug>
  cat > "$1/.backlog/$2/$3.md" <<EOF
# Task: $3

## Metadata

- **ID**: $3
- **Status**: $2
- **Assigned Agent**: go-engineer
- **Worktree**: $4
- **Rejection Count**: 0

## Transition Log

| Date Time | From | To | Agent | Reason/Comment |
| --------- | ---- | -- | ----- | -------------- |
| 2026-06-01 00:00:00 | draft | $2 | task-engineer | Initial task creation |
EOF
}

mkrepo() { # <path>
  git init -q -b trunk "$1"
  git -C "$1" config user.email t@t; git -C "$1" config user.name t
  mkdir -p "$1"/.backlog/{pending,in-progress,completed,in-review,blocked,rejected,accepted}
  printf '.worktree/\n.backlog/.acfw-run.json\n.acfwhip/run/\n' > "$1/.gitignore"
  echo seed > "$1/seed"
  mktask "$1" in-progress backend backend
  mktask "$1" pending navigation navigation
  git -C "$1" add -A; git -C "$1" commit -qm seed
}

# The resolver, in a subshell with no inherited root, from <dir>. Sets OUT, RC, ERR.
resolve() { # <dir> [explicit]
  OUT=$(cd "$1" && . "$LIB" && acfw_trunk_root ${2:+"$2"} 2>"$WORK/err"); RC=$?
  ERR=$(cat "$WORK/err")
}

REPO="$WORK/repo"; mkrepo "$REPO"
WT=$(ACFW_TRUNK_ROOT="$REPO" ACFW_TRUNK_BRANCH=trunk bash "$CC" "$REPO/.backlog/in-progress/backend.md" 2>/dev/null)
echo code > "$WT/code.txt"; git -C "$WT" add code.txt; git -C "$WT" commit -qm 'feat: code'
git -C "$REPO" add .backlog; git -C "$REPO" commit -qm 'task: token' >/dev/null 2>&1

echo "== the resolver =="
resolve "$REPO"
check "main checkout: its own root"                    "[ \"\$OUT\" = \"$REPO\" ] && [ \$RC -eq 0 ]"
resolve "$WT"
check "cwd in a task worktree: the owning root"        "[ \"\$OUT\" = \"$REPO\" ] && [ \$RC -eq 0 ]"
mkdir -p "$WT/sub/dir"
resolve "$WT/sub/dir"
check "cwd deep in a task worktree: the owning root"   "[ \"\$OUT\" = \"$REPO\" ] && [ \$RC -eq 0 ]"
resolve "$WORK" "$WT"
check "explicit root naming a task worktree: refused"  "[ \$RC -eq 8 ] && [ -z \"\$OUT\" ]"
check "the refusal names the owning root"              "printf '%s' \"\$ERR\" | grep -qF \"$REPO\""
OUT=$(cd "$WORK" && . "$LIB" && ACFW_TRUNK_ROOT="$WT" acfw_trunk_root 2>/dev/null); RC=$?
check "env naming a task worktree: refused"            "[ \$RC -eq 8 ] && [ -z \"\$OUT\" ]"
resolve "$WORK" "$REPO"
check "explicit main checkout: accepted"               "[ \"\$OUT\" = \"$REPO\" ] && [ \$RC -eq 0 ]"

NOREPO="$WORK/not-a-repo"; mkdir -p "$NOREPO"
resolve "$NOREPO"
check "outside a repo: empty, not an error"            "[ -z \"\$OUT\" ] && [ \$RC -eq 0 ]"

ln -s "$REPO" "$WORK/link"
resolve "$WORK" "$WORK/link"
check "explicit symlinked root: returned as spelled"   "[ \"\$OUT\" = \"$WORK/link\" ] && [ \$RC -eq 0 ]"
ln -s "$WT" "$WORK/wtlink"
resolve "$WORK" "$WORK/wtlink"
check "explicit symlink to a task worktree: refused"   "[ \$RC -eq 8 ]"

# A main checkout is never a task worktree, whatever its branch is called. phase20-cycle runs exactly
# this shape, and a project is free to name a branch so. It also must not cost a git call.
PLAIN="$WORK/plain"; mkrepo "$PLAIN"; git -C "$PLAIN" checkout -q -b worktree/p20
resolve "$PLAIN"
check "main checkout on worktree/*: still a valid trunk" "[ \"\$OUT\" = \"$PLAIN\" ] && [ \$RC -eq 0 ]"

git -C "$REPO" worktree add -q -b feature "$WORK/feat" trunk
resolve "$WORK/feat"
check "a user's linked worktree on its own branch: valid trunk" "[ \"\$OUT\" = \"$WORK/feat\" ] && [ \$RC -eq 0 ]"
resolve "$WORK" "$WORK/feat"
check "...explicitly, too"                             "[ \"\$OUT\" = \"$WORK/feat\" ] && [ \$RC -eq 0 ]"

git -C "$REPO" worktree add -q -b worktree/stray "$WORK/stray" trunk
resolve "$WORK/stray"
check "on the task namespace with no owner: refused"   "[ \$RC -eq 8 ] && [ -z \"\$OUT\" ]"
check "...and the message says why"                    "printf '%s' \"\$ERR\" | grep -q 'worktree/stray'"

mkdir -p "$REPO/.worktree/_integrate"
git -C "$REPO" worktree add --detach -q "$REPO/.worktree/_integrate/k1" trunk
resolve "$REPO/.worktree/_integrate/k1"
check "the integrator's detached worktree: the owning root" "[ \"\$OUT\" = \"$REPO\" ] && [ \$RC -eq 0 ]"

git -C "$REPO" worktree add --detach -q "$WORK/detached" trunk
resolve "$WORK/detached"
check "a detached linked worktree elsewhere: valid trunk" "[ \"\$OUT\" = \"$WORK/detached\" ] && [ \$RC -eq 0 ]"

# A 3.7.0 run from a task worktree could leave exactly this behind: clean-checkout nested a new
# worktree under the one it took for trunk.
git -C "$REPO" worktree add -q -b worktree/nested "$WT/.worktree/nested" trunk
resolve "$WT/.worktree/nested"
check "a worktree nested in a task worktree: the real root" "[ \"\$OUT\" = \"$REPO\" ] && [ \$RC -eq 0 ]"
git -C "$REPO" worktree remove --force "$WT/.worktree/nested"

SPACED="$WORK/my repo"; mkrepo "$SPACED"
SWT=$(ACFW_TRUNK_ROOT="$SPACED" ACFW_TRUNK_BRANCH=trunk bash "$CC" "$SPACED/.backlog/in-progress/backend.md" 2>/dev/null)
resolve "$SWT"
check "a path with spaces resolves whole"              "[ \"\$OUT\" = \"$SPACED\" ] && [ \$RC -eq 0 ]"

CUSTOM="$WORK/custom"; mkrepo "$CUSTOM"
mkdir -p "$CUSTOM/.acfwhip"; printf 'ACFW_WORKTREE_DIR=.trees\nACFW_BRANCH_PREFIX=task\n' > "$CUSTOM/.acfwhip/config"
printf '.trees/\n' >> "$CUSTOM/.gitignore"
git -C "$CUSTOM" add -A; git -C "$CUSTOM" commit -qm config
CWT=$(ACFW_TRUNK_ROOT="$CUSTOM" ACFW_TRUNK_BRANCH=trunk bash "$CC" "$CUSTOM/.backlog/in-progress/backend.md" 2>/dev/null)
check "custom namespace: the fixture landed there"     "[ \"$CWT\" = \"$CUSTOM/.trees/backend\" ]"
resolve "$CWT"
check "custom namespace: the owning root"              "[ \"\$OUT\" = \"$CUSTOM\" ] && [ \$RC -eq 0 ]"

# acfw_load_namespace SOURCES the config, which overwrites whatever the caller inherited (doctor.sh
# documents the trap). The resolver runs before callers read their env, so it must only read.
printf 'ACFW_INTEGRATION_MODE=override\n' >> "$CUSTOM/.acfwhip/config"
git -C "$CUSTOM" add -A; git -C "$CUSTOM" commit -qm mode
OUT=$(cd "$CWT" && . "$LIB" && ACFW_INTEGRATION_MODE=default; acfw_trunk_root >/dev/null 2>&1; printf '%s' "$ACFW_INTEGRATION_MODE")
check "the resolver does not source the config"        "[ \"\$OUT\" = default ]"

# The config is sourced by acfw_load_namespace, so a trailing comment is legal there. A reader that kept it
# would compare a prefix that matches no branch and call a task worktree a valid trunk: the split again.
COMM="$WORK/commented"; mkrepo "$COMM"
mkdir -p "$COMM/.acfwhip"; printf 'ACFW_WORKTREE_DIR=.wt # ours\nACFW_BRANCH_PREFIX=task   # ours\n' > "$COMM/.acfwhip/config"
printf '.wt/\n' >> "$COMM/.gitignore"; git -C "$COMM" add -A; git -C "$COMM" commit -qm config
COMWT=$(ACFW_TRUNK_ROOT="$COMM" ACFW_TRUNK_BRANCH=trunk bash "$CC" "$COMM/.backlog/in-progress/backend.md" 2>/dev/null)
check "commented config: the fixture landed there"     "[ \"$COMWT\" = \"$COMM/.wt/backend\" ]"
resolve "$COMWT"
check "a trailing config comment does not hide the owner" "[ \"\$OUT\" = \"$COMM\" ] && [ \$RC -eq 0 ]"
resolve "$WORK" "$COMWT"
check "...and an explicit claim is still refused"      "[ \$RC -eq 8 ]"

echo "== the field report, from inside a task worktree with no env =="
TIP_BRANCH=$(git -C "$REPO" rev-parse worktree/backend)

SNAP=$(cd "$WT" && bash "$STORE" snapshot 2>/dev/null); RC=$?
check "snapshot runs"                                  "[ \$RC -eq 0 ]"
check "snapshot reports the root as trunkRoot"         "printf '%s' \"\$SNAP\" | grep -qF '\"trunkRoot\":\"$REPO\"'"
check "snapshot reports the trunk branch"              "printf '%s' \"\$SNAP\" | grep -qF '\"trunkBranch\":\"trunk\"'"

SCANOUT=$(cd "$WT" && bash "$SCAN" 2>/dev/null)
check "the scanner, called directly, agrees"           "printf '%s' \"\$SCANOUT\" | grep -qF '\"trunkRoot\":\"$REPO\"'"

INFO=$(cd "$WT" && bash "$STORE" info 2>/dev/null)
check "info names the root"                            "printf '%s' \"\$INFO\" | grep -qF '\"trunkRoot\":\"$REPO\"'"
check "info names the trunk branch"                    "printf '%s' \"\$INFO\" | grep -qF '\"trunkBranch\":\"trunk\"'"
check "info puts the run lock at the root"             "printf '%s' \"\$INFO\" | grep -qF '\"runLock\":\"$REPO/.backlog/.acfw-run.json\"'"
ROOTOUT=$(cd "$WT/sub/dir" && bash "$STORE" root 2>/dev/null); RC=$?
check "acfw-store root names the owning root"          "[ \$RC -eq 0 ] && [ \"\$ROOTOUT\" = \"$REPO\" ]"
ROOTOUT=$(cd "$REPO" && bash "$STORE" root 2>/dev/null)
check "...and the root itself from the root"           "[ \"\$ROOTOUT\" = \"$REPO\" ]"
ACFW_TRUNK_ROOT="$WT" bash "$STORE" root >/dev/null 2>&1; RC=$?
check "...and refuses a claim naming a task worktree"  "[ \$RC -eq 8 ]"
INFOMAIN=$(cd "$REPO" && bash "$STORE" info 2>/dev/null)
check "info from the root says the same"               "printf '%s' \"\$INFOMAIN\" | grep -qF '\"trunkRoot\":\"$REPO\"' && printf '%s' \"\$INFOMAIN\" | grep -qF '\"trunkBranch\":\"trunk\"'"

OUT=$(cd "$WT" && bash "$STORE" transition backend completed orchestrator 'moved from a worktree cwd' 0 0 2>&1); RC=$?
check "transition succeeds"                            "[ \$RC -eq 0 ]"
check "the ROOT card moved"                            "[ -f \"$REPO/.backlog/completed/backend.md\" ] && [ ! -f \"$REPO/.backlog/in-progress/backend.md\" ]"
check "the worktree's copy did not move"               "[ -f \"$WT/.backlog/in-progress/backend.md\" ] && [ ! -f \"$WT/.backlog/completed/backend.md\" ]"
check "the state commit is on trunk"                   "git -C \"$REPO\" log -1 --format=%s trunk | grep -q backend"
check "no state commit landed on the task branch"      "[ \"\$(git -C \"$REPO\" rev-parse worktree/backend)\" = \"$TIP_BRANCH\" ]"

OUT=$(cd "$WT" && bash "$CC" "$REPO/.backlog/completed/backend.md" 2>"$WORK/cc.err"); RC=$?
check "clean-checkout does not exit 2 on its own branch" "[ \$RC -eq 0 ]"
check "clean-checkout prints the real worktree"        "[ \"\$OUT\" = \"$WT\" ]"
check "the token row is in the root card"              "grep -qE '\\| clean-checkout \\| ok \\|' \"$REPO/.backlog/completed/backend.md\""
git -C "$REPO" add .backlog; git -C "$REPO" commit -qm 'task: token again' >/dev/null 2>&1

# A slug with no branch yet. On 3.7.0 this nested a new worktree under the task worktree, forked from
# the task branch, where the root's doctor could not see it.
NAV=$(cd "$WT" && bash "$CC" "$REPO/.backlog/pending/navigation.md" 2>/dev/null); RC=$?
check "a new slug's worktree goes under the root"      "[ \$RC -eq 0 ] && [ \"\$NAV\" = \"$REPO/.worktree/navigation\" ]"
check "...and nothing nested under the task worktree"  "[ ! -e \"$WT/.worktree/navigation\" ]"
check "...forked from trunk, not from the task branch" "git -C \"$REPO\" merge-base --is-ancestor worktree/navigation trunk"
git -C "$REPO" add .backlog; git -C "$REPO" commit -qm 'task: token nav' >/dev/null 2>&1

# A card only the root has: the worktree's fork-time copy cannot know it, so seeing it proves which
# store the doctor walked. A bare SUMMARY line would pass from either.
mktask "$REPO" pending rootonly rootonly
sed -i.bak 's/^- \*\*Rejection Count\*\*: 0/- **Rejection Count**: 99/' "$REPO/.backlog/pending/rootonly.md"; rm -f "$REPO/.backlog/pending/rootonly.md.bak"
git -C "$REPO" add -A; git -C "$REPO" commit -qm 'task: rootonly'
DOC=$(cd "$WT" && bash "$STORE" doctor 2>/dev/null)
check "the doctor walks the root store"                "printf '%s' \"\$DOC\" | grep -q 'rejection-count-out-of-range|rootonly'"
DOC2=$(cd "$WT" && bash "$DOCTOR" 2>/dev/null)
check "the doctor, called directly, too"               "printf '%s' \"\$DOC2\" | grep -q 'rejection-count-out-of-range|rootonly'"

OUT=$(cd "$WT" && bash "$MOVE" navigation draft 2>&1); RC=$?
check "whip-move moves the root card"                  "[ -f \"$REPO/.backlog/draft/navigation.md\" ] && [ ! -f \"$REPO/.backlog/pending/navigation.md\" ]"

echo "== an explicit root naming a task worktree is refused everywhere =="
HEAD_BEFORE=$(git -C "$REPO" rev-parse worktree/backend)
ACFW_TRUNK_ROOT="$WT" bash "$STORE" info >/dev/null 2>&1; RC=$?
check "acfw-store info exits 8"                        "[ \$RC -eq 8 ]"
ACFW_TRUNK_ROOT="$WT" ACFW_TRUNK_BRANCH=worktree/backend bash "$STORE" transition backend blocked orchestrator x 0 0 >/dev/null 2>&1; RC=$?
check "acfw-store transition exits 8"                  "[ \$RC -eq 8 ]"
ACFW_TRUNK_ROOT="$WT" ACFW_TRUNK_BRANCH=worktree/backend bash "$AT" "$WT/.backlog/in-progress/backend.md" blocked orchestrator x 0 0 >/dev/null 2>&1; RC=$?
check "apply-transition exits 8"                       "[ \$RC -eq 8 ]"
check "...and the worktree copy did not move"          "[ -f \"$WT/.backlog/in-progress/backend.md\" ]"
ACFW_TRUNK_ROOT="$WT" bash "$CC" "$REPO/.backlog/completed/backend.md" >/dev/null 2>&1; RC=$?
check "clean-checkout exits 8"                         "[ \$RC -eq 8 ]"
ACFW_TRUNK_ROOT="$WT" bash "$DOCTOR" --quiet >/dev/null 2>&1; RC=$?
check "the doctor exits 8"                             "[ \$RC -eq 8 ]"
(cd "$WORK" && bash "$DOCTOR" --quiet "$WT") >/dev/null 2>&1; RC=$?
check "the doctor's positional root is held to it too" "[ \$RC -eq 8 ]"
ACFW_TRUNK_ROOT="$WT" bash "$SCAN" >/dev/null 2>&1; RC=$?
check "the scanner exits 8"                            "[ \$RC -eq 8 ]"
check "nothing was committed on the task branch"       "[ \"\$(git -C \"$REPO\" rev-parse worktree/backend)\" = \"$HEAD_BEFORE\" ]"

echo "== no state script keeps the raw fallback =="
for f in skills/lib/bin/acfw-store adapters/files/acfw-store-files skills/go/bin/apply-transition.sh \
         skills/clean-checkout-before-task/bin/clean-checkout.sh skills/go/bin/scan-backlog.sh \
         skills/whip-doctor/bin/doctor.sh skills/lib/bin/acfw-doctor-generic.sh \
         skills/lib/bin/acfw-enrich-snapshot.sh skills/whip-move/bin/whip-move.sh skills/lib/bin/acfw-focus \
         skills/lib/bin/acfw-autopilot skills/lib/bin/acfw-spec; do
  check "$(basename "$f") resolves through acfw_trunk_root" \
    "grep -q 'acfw_trunk_root' \"$ACF_WHIP/$f\" && ! grep -qE '^[A-Z_]*ROOT=.*rev-parse --show-toplevel' \"$ACF_WHIP/$f\""
done
check "/retro works from the real root, not from git's idea of one" "! grep -q 'cd \"\$(git rev-parse --show-toplevel)\"' \"$ACF_WHIP/skills/retro/SKILL.md\" && [ \"\$(grep -c 'acfw-store\" root) && cd' \"$ACF_WHIP/skills/retro/SKILL.md\")\" -eq 9 ]"
check "acfw-cycle resolves its store verbs through it too" "grep -q 'REPO_ROOT=\$(acfw_trunk_root) || exit 8' \"$ACF_WHIP/skills/lib/bin/acfw-cycle\""
check "go and task skills read the root from acfw-store info" \
  "! grep -q 'TRUNK_ROOT=\$(git rev-parse --show-toplevel)' \"$ACF_WHIP/skills/go/SKILL.md\" && ! grep -q 'TRUNK_ROOT=\$(git rev-parse --show-toplevel)' \"$ACF_WHIP/skills/task/SKILL.md\""

echo
echo "phase25-trunk-root: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
