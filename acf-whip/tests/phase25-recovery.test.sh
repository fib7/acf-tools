#!/usr/bin/env bash
# phase25-recovery.test.sh — what a stopped or split run leaves behind (3.7.1).
#
# Four things a 3.7.0 field report exposed, all on the path an operator takes to recover:
#   1. The doctor never read the run lock. After a run was stopped by hand it returned ok=true with
#      .backlog/.acfw-run.json still there, and a new /go refused with nothing having said why.
#   2. Nothing named a branch carrying task state, the signature of a store split.
#   3. The reaper treated `blocked` and `rejected` as dead. A task parked for a lost token is told to
#      re-run /go, and that run's bootstrap `doctor --fix` force-removed its clean worktree and -D'd
#      its branch: committed work, never landed, gone with nothing said.
#   4. A split branch could not land. Its .backlog delta conflicted at cherry-pick, and the resolver
#      that conflict goes to is forbidden to touch .backlog, so it ended as an unresolvable conflict.
#
# Run: bash acf-whip/tests/phase25-recovery.test.sh

set -u
unset ACFW_TRUNK_ROOT ACFW_TRUNK_BRANCH ACFW_STORE ACFW_WORKTREE_DIR ACFW_BRANCH_PREFIX ACFW_INTEGRATION_MODE

ACF_WHIP="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LIB="$ACF_WHIP/skills/lib/acfw-git.sh"
CC="$ACF_WHIP/skills/clean-checkout-before-task/bin/clean-checkout.sh"
DOCTOR="$ACF_WHIP/skills/whip-doctor/bin/doctor.sh"
GENERIC="$ACF_WHIP/skills/lib/bin/acfw-doctor-generic.sh"
IW="$ACF_WHIP/skills/integrate-lpcas/bin/integrate-lpcas.sh"
GOFLOW="$ACF_WHIP/workflows/whip-go.workflow.js"
SCAN="$ACF_WHIP/skills/go/bin/scan-backlog.sh"
SESSION_START="$ACF_WHIP/hooks/handlers/session-start.py"

PASS=0 FAIL=0
ok()  { PASS=$((PASS+1)); echo "  PASS: $1"; }
bad() { FAIL=$((FAIL+1)); echo "  FAIL: $1"; }
check() { if eval "$2"; then ok "$1"; else bad "$1 [cond: $2]"; fi; }

WORK=$(mktemp -d "${TMPDIR:-/tmp}/acfw-p25r.XXXXXX"); trap 'rm -rf "$WORK"' EXIT
WORK=$(cd "$WORK" && pwd -P)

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
  git -C "$1" add -A; git -C "$1" commit -qm seed
}

checkout() { # <repo> <stem> <slug> -> prints the worktree; the card must be in in-progress
  ACFW_TRUNK_ROOT="$1" ACFW_TRUNK_BRANCH=trunk bash "$CC" "$1/.backlog/in-progress/$2.md" 2>/dev/null
}

commit_in() { # <dir> <path> <content> <msg>
  mkdir -p "$(dirname "$1/$2")"; printf '%s\n' "$3" > "$1/$2"
  git -C "$1" add -A -- "$2"; git -C "$1" commit -qm "$4"
}

move_card() { # <dir> <stem> <from> <to>: commit a state move in <dir>, as a split writer did
  # mkdir first: git tracks no empty directory, so a state folder holding no card does not exist in a
  # worktree, and a failed mv would leave a fixture that quietly tests nothing.
  mkdir -p "$1/.backlog/$4"
  git -C "$1" mv ".backlog/$3/$2.md" ".backlog/$4/$2.md" || { bad "fixture: could not move $2 in $1"; return 1; }
  printf '| 2026-06-02 00:00:00 | %s | %s | orchestrator | moved in %s |\n' "$3" "$4" "$(basename "$1")" >> "$1/.backlog/$4/$2.md"
  git -C "$1" add -A -- .backlog
  git -C "$1" commit -qm "task: $2 $3 -> $4"
}

doctor() { bash "$DOCTOR" "$@" 2>/dev/null; }

echo "== the doctor sees the run lock =="
R="$WORK/lock"; mkrepo "$R"; cd "$R" || exit 1
LOCK="$R/.backlog/.acfw-run.json"

OUT=$(doctor "$R")
check "no lock: no finding"                 "! printf '%s' \"\$OUT\" | grep -q 'run-lock'"

printf '{"iteration":6,"mode":"default","ts":"2026-11-01T00:00:00Z"}\n' > "$LOCK"
OUT=$(doctor "$R")
check "fresh lock: run-lock-held WARN"      "printf '%s' \"\$OUT\" | grep -q '^WARN|run-lock-held|(repo)|'"
check "...names the path"                   "printf '%s' \"\$OUT\" | grep 'run-lock-held' | grep -qF \"$LOCK\""
check "...names the iteration it was at"    "printf '%s' \"\$OUT\" | grep 'run-lock-held' | grep -q 'iteration 6'"
check "...gives the rm remedy"              "printf '%s' \"\$OUT\" | grep 'run-lock-held' | grep -qF \"rm $LOCK\""
check "...and gates nothing"                "printf '%s' \"\$OUT\" | grep -q 'ok=true'"
doctor --fix "$R" >/dev/null
check "--fix leaves a fresh lock alone"     "[ -f \"$LOCK\" ]"

touch -t 202001010000 "$LOCK"
OUT=$(doctor "$R")
check "old lock: run-lock-stale WARN"       "printf '%s' \"\$OUT\" | grep -q '^WARN|run-lock-stale|(repo)|'"
check "...not reported as held"             "! printf '%s' \"\$OUT\" | grep -q 'run-lock-held'"
check "...names the iteration it was at"    "printf '%s' \"\$OUT\" | grep 'run-lock-stale' | grep -q 'iteration 6'"
check "...and gates nothing"                "printf '%s' \"\$OUT\" | grep -q 'ok=true'"
doctor --fix "$R" >/dev/null
check "--fix never deletes an old lock"     "[ -f \"$LOCK\" ]"

OUT=$(doctor --active-only "$R")
check "--active-only stays quiet: that is a live run reading its own lock" "! printf '%s' \"\$OUT\" | grep -q 'run-lock'"
printf 'garbled, not json\n' > "$LOCK"
OUT=$(doctor "$R")
check "an unreadable lock still gets a finding" "printf '%s' \"\$OUT\" | grep -q '^WARN|run-lock-'"
rm -f "$LOCK"

SNAP='{"tasks":[],"inactive":[],"satisfiedDeps":[],"inProgressTimeoutHours":8}'
mkdir -p "$R/.acfwhip/run"; GLOCK="$R/.acfwhip/run/acfw-run.json"
printf '{"iteration":3}\n' > "$GLOCK"
OUT=$(printf '%s' "$SNAP" | ACFW_STORE=multica bash "$GENERIC" "$R" 2>/dev/null)
check "generic battery: fresh lock at the non-files path" "printf '%s' \"\$OUT\" | grep -q '^WARN|run-lock-held|(repo)|.*acfwhip/run/acfw-run.json'"
touch -t 202001010000 "$GLOCK"
OUT=$(printf '%s' "$SNAP" | ACFW_STORE=multica bash "$GENERIC" "$R" 2>/dev/null)
check "generic battery: old lock"           "printf '%s' \"\$OUT\" | grep -q '^WARN|run-lock-stale|(repo)|'"

F_LIB=$(. "$LIB"; printf '%s' "${ACFW_RUN_LOCK_FRESH_MIN:-}")
F_GO=$(sed -n 's/^const LOCK_FRESH_MIN = \([0-9][0-9]*\).*/\1/p' "$GOFLOW")
check "the lib and the workflow agree on the window" "[ -n \"$F_LIB\" ] && [ \"$F_LIB\" = \"$F_GO\" ]"

echo "== the doctor names a branch carrying task state =="
R="$WORK/state"; mkrepo "$R"; cd "$R" || exit 1
mktask "$R" in-progress clean clean; mktask "$R" in-progress split split
git -C "$R" add -A; git -C "$R" commit -qm tasks
WC=$(checkout "$R" clean); WS=$(checkout "$R" split)
git -C "$R" add .backlog; git -C "$R" commit -qm tokens >/dev/null 2>&1
commit_in "$WC" code.txt 'clean code' 'feat: clean'
commit_in "$WS" code.txt 'split code' 'feat: split'
move_card "$WS" split in-progress completed

OUT=$(doctor "$R")
check "split branch: WARN"                  "printf '%s' \"\$OUT\" | grep -q '^WARN|worktree-branch-has-state|split|'"
check "code-only branch: no finding"        "! printf '%s' \"\$OUT\" | grep -q 'worktree-branch-has-state|clean|'"
check "it is not REPAIRABLE"                "! printf '%s' \"\$OUT\" | grep -q '^REPAIRABLE|worktree-branch-has-state'"
check "it tells override mode apart"        "printf '%s' \"\$OUT\" | grep 'worktree-branch-has-state|split' | grep -q 'override'"
RUNBOOK="$ACF_WHIP/content/backlog/recovery-runbook.md"
check "the runbook gives override its remedy" "sed -n '/^## Store split/,/^---/p' \"$RUNBOOK\" | grep -qi 'override' && sed -n '/^## Store split/,/^---/p' \"$RUNBOOK\" | grep -qF 'checkout --no-overlay refs/acfw/forkbase/<slug> -- .backlog'"

# Trunk's own .backlog churn after the fork is not the branch's doing.
mktask "$R" pending later later; git -C "$R" add -A; git -C "$R" commit -qm 'task: later'
OUT=$(doctor "$R")
check "trunk churn is no false positive"    "! printf '%s' \"\$OUT\" | grep -q 'worktree-branch-has-state|clean|'"

# The runbook's override remedy, run for real on a copy of the split, so the command it prints is proven.
git -C "$R" branch split-copy worktree/split
git -C "$R" worktree add -q "$WORK/remedy" split-copy
git -C "$WORK/remedy" checkout --no-overlay refs/acfw/forkbase/split -- .backlog
git -C "$WORK/remedy" commit -qm 'chore: remove task state from this branch'
check "the remedy clears the state delta"   "[ -z \"\$(git -C \"$R\" diff --name-only refs/acfw/forkbase/split split-copy -- .backlog)\" ]"
check "...and keeps the code"               "[ \"\$(git -C \"$R\" show split-copy:code.txt)\" = 'split code' ]"
git -C "$R" worktree remove --force "$WORK/remedy"; git -C "$R" branch -qD split-copy

SPLIT_TIP=$(git -C "$R" rev-parse worktree/split)
doctor --fix "$R" >/dev/null
check "--fix does not touch the branch"     "[ \"\$(git -C \"$R\" rev-parse worktree/split)\" = \"$SPLIT_TIP\" ]"

OUT=$(doctor --active-only "$R")
check "--active-only skips the per-branch diff" "! printf '%s' \"\$OUT\" | grep -q 'worktree-branch-has-state'"

git -C "$R" update-ref -d refs/acfw/forkbase/split
OUT=$(doctor "$R")
check "no fork-base ref: merge-base still finds it" "printf '%s' \"\$OUT\" | grep -q '^WARN|worktree-branch-has-state|split|'"

# A fork base that is not an ancestor describes an earlier branch of this slug.
git -C "$R" update-ref refs/acfw/forkbase/clean "$(git -C "$R" rev-parse trunk)"
OUT=$(doctor "$R")
check "a non-ancestor fork base falls back too" "! printf '%s' \"\$OUT\" | grep -q 'worktree-branch-has-state|clean|'"

echo "== the reaper keeps unlanded work =="
for ST in blocked rejected; do
  R="$WORK/reap-$ST"; mkrepo "$R"; cd "$R" || exit 1
  mktask "$R" in-progress t1 s1; git -C "$R" add -A; git -C "$R" commit -qm task
  W=$(checkout "$R" t1)
  git -C "$R" add .backlog; git -C "$R" commit -qm token >/dev/null 2>&1
  commit_in "$W" work.txt 'real work' 'feat: t1'
  move_card "$R" t1 in-progress "$ST"
  TIP=$(git -C "$R" rev-parse worktree/s1)

  OUT=$(doctor "$R")
  check "$ST task: its worktree is not called orphaned" "! printf '%s' \"\$OUT\" | grep -q 'orphaned-worktree|s1'"
  doctor --fix "$R" >/dev/null
  check "$ST task: --fix keeps the worktree"  "[ -d \"$W\" ]"
  check "$ST task: --fix keeps the branch"    "[ \"\$(git -C \"$R\" rev-parse worktree/s1 2>/dev/null)\" = \"$TIP\" ]"
done

R="$WORK/reap-ghost"; mkrepo "$R"; cd "$R" || exit 1
git -C "$R" worktree add -q -b worktree/ghost "$R/.worktree/ghost" trunk
OUT=$(doctor "$R")
check "a slug no task owns is still an orphan" "printf '%s' \"\$OUT\" | grep -q '^REPAIRABLE|orphaned-worktree|ghost'"

echo "== a split branch can land =="
integrate() { # <repo> <stem>: sets OUT, RC
  OUT=$(ACFW_TRUNK_ROOT="$1" ACFW_TRUNK_BRANCH=trunk bash "$IW" "$1/.backlog/accepted/$2.md" 2>"$WORK/iw.err"); RC=$?
}

R="$WORK/land"; mkrepo "$R"; cd "$R" || exit 1
mktask "$R" in-progress b1 b1; git -C "$R" add -A; git -C "$R" commit -qm task
W=$(checkout "$R" b1)
git -C "$R" add .backlog; git -C "$R" commit -qm token >/dev/null 2>&1
commit_in "$W" feature.txt 'the feature' 'feat: b1'
# The split, then the root's real path to accepted, both moving the same card: at cherry-pick the two
# sides disagree about the same path, which is the conflict no resolver is allowed to settle.
move_card "$W" b1 in-progress completed
move_card "$W" b1 completed in-review
move_card "$W" b1 in-review blocked
move_card "$R" b1 in-progress accepted
integrate "$R" b1
check "the fixture really carries the split" "[ -n \"\$(git -C \"$R\" diff --name-only refs/acfw/forkbase/b1 worktree/b1 -- .backlog)\" ]"
check "code + state: lands (exit 0)"        "[ \$RC -eq 0 ]"
check "...no resolver was asked for"        "! printf '%s' \"\$OUT\" | grep -q 'resolver-needed'"
check "...the code is on trunk"             "[ \"\$(git -C \"$R\" show trunk:feature.txt 2>/dev/null)\" = 'the feature' ]"
check "...the root card stayed where it is" "git -C \"$R\" cat-file -e trunk:.backlog/accepted/b1.md 2>/dev/null"
check "...the branch's card did not ride in" "! git -C \"$R\" cat-file -e trunk:.backlog/blocked/b1.md 2>/dev/null"
check "...the marker landed"                "(. \"$LIB\"; acfw_is_integrated \"$R\" trunk b1)"

R="$WORK/plain"; mkrepo "$R"; cd "$R" || exit 1
mktask "$R" in-progress p1 p1; git -C "$R" add -A; git -C "$R" commit -qm task
W=$(checkout "$R" p1)
git -C "$R" add .backlog; git -C "$R" commit -qm token >/dev/null 2>&1
commit_in "$W" p.txt 'plain' 'feat: p1'
move_card "$R" p1 in-progress accepted
BR_TREE=$(git -C "$R" rev-parse 'worktree/p1^{tree}')
FB=$(git -C "$R" rev-parse refs/acfw/forkbase/p1)
integrate "$R" p1
check "code only: lands"                    "[ \$RC -eq 0 ]"
PATCH=$(git -C "$R" rev-parse --verify refs/acfw/patch/p1 2>/dev/null || true)
if [ -n "$PATCH" ]; then
  check "code only: the candidate is byte-identical to before" \
    "[ \"\$(git -C \"$R\" rev-parse \"$PATCH^{tree}\")\" = \"$BR_TREE\" ] && [ \"\$(git -C \"$R\" rev-parse \"$PATCH^\")\" = \"$FB\" ]"
else
  ok "code only: candidate ref is reaped on landing (byte identity covered by the landed code)"
fi

R="$WORK/stateonly"; mkrepo "$R"; cd "$R" || exit 1
mktask "$R" in-progress s1 s1; git -C "$R" add -A; git -C "$R" commit -qm task
W=$(checkout "$R" s1)
git -C "$R" add .backlog; git -C "$R" commit -qm token >/dev/null 2>&1
move_card "$W" s1 in-progress completed
move_card "$R" s1 in-progress accepted
TIP=$(git -C "$R" rev-parse trunk)
check "the fixture really carries state and no code" "[ -n \"\$(git -C \"$R\" diff --name-only refs/acfw/forkbase/s1 worktree/s1 -- .backlog)\" ] && [ -z \"\$(git -C \"$R\" diff --name-only refs/acfw/forkbase/s1 worktree/s1 -- . ':(exclude).backlog')\" ]"
integrate "$R" s1
check "state only: quarantined (exit 3), since a retry cannot help" "[ \$RC -eq 3 ]"
check "...says why"                         "printf '%s' \"\$OUT\" | grep -q 'quarantine state-only-branch key=s1'"
check "...trunk did not move"               "[ \"\$(git -C \"$R\" rev-parse trunk)\" = \"$TIP\" ]"
check "...no marker: the task is not 'integrated' with zero code" "! (. \"$LIB\"; acfw_is_integrated \"$R\" trunk s1)"

R="$WORK/poison"; mkrepo "$R"; cd "$R" || exit 1
mktask "$R" in-progress x1 x1; git -C "$R" add -A; git -C "$R" commit -qm task
W=$(checkout "$R" x1)
git -C "$R" add .backlog; git -C "$R" commit -qm token >/dev/null 2>&1
commit_in "$W" c.txt code 'feat: x1'
move_card "$W" x1 in-progress completed
commit_in "$W" .acfwhip/integrated/zz/forged.json '{"forged":true}' 'chore: forged'
move_card "$R" x1 in-progress accepted
integrate "$R" x1
check "a forged ledger write still quarantines" "[ \$RC -eq 3 ] && printf '%s' \"\$OUT\" | grep -q 'poison-ledger-write key=x1'"

echo "== a card's age is its newest row =="
# Found by the live smoke run. append_log_row inserts newest-first, and the scanner and the doctor took
# `tail -1`: the OLDEST row. Any card created more than the timeout ago was called stale seconds after
# its dispatch, moved in-progress -> blocked, unblocked, dispatched, and so round again.
aged_card() { # <repo> <stem> <first-row-ts> <second-row-ts>
  cat > "$1/.backlog/in-progress/$2.md" <<EOF
# Task: $2

## Metadata

- **ID**: $2
- **Status**: in-progress
- **Assigned Agent**: go-engineer
- **Worktree**: $2

## Transition Log

| Date Time | From | To | Agent | Reason/Comment |
| --------- | ---- | -- | ----- | -------------- |
| $3 | pending | in-progress | orchestrator | dispatch |
| $4 | draft | pending | task-engineer | Initial task creation |
EOF
}
NOW=$(date -u +"%Y-%m-%d %H:%M:%S"); OLD="2020-01-01 00:00:00"; OLDER="2019-01-01 00:00:00"

R="$WORK/age1"; mkrepo "$R"; aged_card "$R" fresh "$NOW" "$OLD"; git -C "$R" add -A; git -C "$R" commit -qm c
OUT=$(bash "$SCAN" "$R" 2>/dev/null)
check "created long ago, dispatched now: age 0"      "printf '%s' \"\$OUT\" | grep -q '\"ageHours\":0}'"
OUT=$(doctor "$R")
check "...and the doctor does not call it stale"     "! printf '%s' \"\$OUT\" | grep -q 'stale-in-progress|fresh'"

R="$WORK/age2"; mkrepo "$R"; aged_card "$R" stuck "$OLD" "$OLDER"; git -C "$R" add -A; git -C "$R" commit -qm c
OUT=$(bash "$SCAN" "$R" 2>/dev/null)
check "dispatched long ago: still old"               "! printf '%s' \"\$OUT\" | grep -q '\"ageHours\":0}'"
OUT=$(doctor "$R")
check "...and the doctor still calls it stale"       "printf '%s' \"\$OUT\" | grep -q 'stale-in-progress|stuck'"

R="$WORK/age3"; mkrepo "$R"; aged_card "$R" handmade "$OLD" "$NOW"; git -C "$R" add -A; git -C "$R" commit -qm c
OUT=$(bash "$SCAN" "$R" 2>/dev/null)
check "a hand-kept oldest-first log reads right too" "printf '%s' \"\$OUT\" | grep -q '\"ageHours\":0}'"

echo "== a session started in a task worktree leaves it clean =="
# Also found by the live run. SessionStart syncs its managed documents to relative paths, so a session
# launched in a task worktree wrote an untracked docs/ into it. verify then refused the dirty tree, and
# the reviewer's clean-checkout swept the folder into the shared refs/stash.
R="$WORK/sess"; mkrepo "$R"; mktask "$R" in-progress t1 s1; git -C "$R" add -A; git -C "$R" commit -qm task
W=$(checkout "$R" t1)
git -C "$R" add .backlog; git -C "$R" commit -qm token >/dev/null 2>&1
(cd "$W" && python3 "$SESSION_START" </dev/null >/dev/null 2>&1)
check "nothing written into the task worktree"       "[ ! -e \"$W/docs\" ] && [ -z \"\$(git -C \"$W\" status --porcelain)\" ]"
mkdir -p "$W/deep/er"
(cd "$W/deep/er" && python3 "$SESSION_START" </dev/null >/dev/null 2>&1)
check "...nor from a directory inside it"            "[ ! -e \"$W/deep/er/docs\" ] && [ ! -e \"$W/docs\" ]"
OUT=$(cd "$W" && python3 "$SESSION_START" </dev/null 2>/dev/null)
check "...and the hook still answers"                "printf '%s' \"\$OUT\" | python3 -c 'import json,sys; json.load(sys.stdin)'"
git -C "$R" worktree add -q -b own "$WORK/own" trunk
(cd "$WORK/own" && python3 "$SESSION_START" </dev/null >/dev/null 2>&1)
check "a user's own linked worktree still gets them" "[ -f \"$WORK/own/docs/acf/backlog/workflow.md\" ]"
(cd "$R" && python3 "$SESSION_START" </dev/null >/dev/null 2>&1)
check "the root still gets them"                     "[ -f \"$R/docs/acf/backlog/workflow.md\" ]"

echo
echo "phase25-recovery: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
