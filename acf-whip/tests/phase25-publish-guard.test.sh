#!/usr/bin/env bash
# phase25-publish-guard.test.sh — a /go run does not publish (3.7.1).
#
# A 3.7.0 field report: a local run pushed and opened a real pull request. No shipped script pushes,
# and that was the whole of the guarantee. The agents /go dispatches hold a general Bash tool, they
# read the project's instructions, and nothing told them not to, so "acf-whip never pushes" held for
# the scripts and not for what the scripts start.
#
# The hook runs on every Bash call of every session with acf-whip enabled, so two things are pinned as
# hard as the denial itself: an ordinary command costs no interpreter, and any failure of its own fails
# open, because a broken guard must never take Bash away from a session.
#
# Run: bash acf-whip/tests/phase25-publish-guard.test.sh

set -u
unset ACFW_TRUNK_ROOT ACFW_TRUNK_BRANCH ACFW_STORE ACFW_WORKTREE_DIR ACFW_BRANCH_PREFIX ACFW_INTEGRATION_MODE

ACF_WHIP="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
GUARD="$ACF_WHIP/hooks/handlers/publish-guard.sh"
CC="$ACF_WHIP/skills/clean-checkout-before-task/bin/clean-checkout.sh"

PASS=0 FAIL=0
ok()  { PASS=$((PASS+1)); echo "  PASS: $1"; }
bad() { FAIL=$((FAIL+1)); echo "  FAIL: $1"; }
check() { if eval "$2"; then ok "$1"; else bad "$1 [cond: $2]"; fi; }

WORK=$(mktemp -d "${TMPDIR:-/tmp}/acfw-p25g.XXXXXX"); trap 'rm -rf "$WORK"' EXIT
WORK=$(cd "$WORK" && pwd -P)

R="$WORK/repo"; git init -q -b trunk "$R"
git -C "$R" config user.email t@t; git -C "$R" config user.name t
mkdir -p "$R"/.backlog/{pending,in-progress,completed,in-review,blocked,rejected,accepted}
printf '.worktree/\n.backlog/.acfw-run.json\n.acfwhip/run/\n' > "$R/.gitignore"
cat > "$R/.backlog/in-progress/t1.md" <<'EOF'
# Task: t1

## Metadata

- **ID**: t1
- **Status**: in-progress
- **Worktree**: s1

## Transition Log

| Date Time | From | To | Agent | Reason/Comment |
| --------- | ---- | -- | ----- | -------------- |
EOF
git -C "$R" add -A; git -C "$R" commit -qm seed
W=$(ACFW_TRUNK_ROOT="$R" ACFW_TRUNK_BRANCH=trunk bash "$CC" "$R/.backlog/in-progress/t1.md" 2>/dev/null)
LOCK="$R/.backlog/.acfw-run.json"

payload() { # <cwd> <agent_id or ""> <command> [tool]
  python3 - "$1" "$2" "$3" "${4:-Bash}" <<'PY'
import json, sys
cwd, agent, cmd, tool = sys.argv[1:5]
d = {"session_id": "s", "cwd": cwd, "hook_event_name": "PreToolUse", "tool_name": tool, "tool_input": {"command": cmd}}
if agent:
    d["agent_id"] = agent
    d["agent_type"] = "whippet"
print(json.dumps(d))
PY
}

guard() { # <cwd> <agent_id or ""> <command>: sets OUT, RC
  OUT=$(payload "$1" "$2" "$3" | "$GUARD" 2>/dev/null); RC=$?
}
denied() { # the documented deny shape, and nothing short of it
  [ "$RC" -eq 0 ] && printf '%s' "$OUT" | python3 -c '
import json, sys
d = json.load(sys.stdin)["hookSpecificOutput"]
sys.exit(0 if d["hookEventName"] == "PreToolUse" and d["permissionDecision"] == "deny" and d["permissionDecisionReason"] else 1)' 2>/dev/null
}
allowed() { [ "$RC" -eq 0 ] && [ -z "$OUT" ]; }

ago() { # <minutes>: a touch -t stamp that many minutes back (local time, as touch reads it)
  date -v-"$1"M +%Y%m%d%H%M.%S 2>/dev/null || date -d "$1 minutes ago" +%Y%m%d%H%M.%S
}

expect_deny() { # <command>
  guard "$R" agent-1 "$1"
  if denied; then ok "denies: $(printf '%s' "$1" | head -1)"; else bad "should deny: $1 [rc=$RC out=$OUT]"; fi
}
expect_allow() { # <command>
  guard "$R" agent-1 "$1"
  if allowed; then ok "allows: $(printf '%s' "$1" | head -1)"; else bad "should allow: $1 [rc=$RC out=$OUT]"; fi
}

echo '{"iteration":1}' > "$LOCK"

echo "== what counts as publishing =="
expect_deny 'git push'
expect_deny 'git push origin main'
expect_deny 'git -C /some/where push origin main'
expect_deny 'git -c http.extraHeader=x push'
expect_deny 'git --git-dir=/x/.git push'
expect_deny 'git --git-dir /x/.git push'
expect_deny 'git --no-pager push'
expect_deny '/usr/bin/git push'
expect_deny 'env FOO=1 git push'
expect_deny 'FOO=1 git push'
expect_deny 'command git push'
expect_deny 'printf main | xargs git push origin'
expect_deny "bash -c 'git push'"
expect_deny 'sh -c "git push origin main"'
expect_deny "eval 'git push'"
expect_deny 'echo $(git push)'
expect_deny 'echo `git push`'
expect_deny 'cd sub && git push'
expect_deny 'true; git push'
expect_deny 'false || git push'
expect_deny '(git push)'
expect_deny 'git subtree push --prefix=x origin main'
expect_deny 'git lfs push origin main'
expect_deny 'git send-pack origin main'
expect_deny 'gh pr create --fill'
expect_deny 'gh pr merge 12 --squash'
expect_deny 'gh pr ready 12'
expect_deny 'gh --repo o/r pr create --fill'
expect_deny 'gh api -X POST repos/o/r/pulls'
expect_deny 'gh api --method PATCH repos/o/r/pulls/1'
expect_deny 'gh api repos/o/r/pulls -f title=x'
expect_deny 'glab mr create --fill'
expect_deny 'glab mr merge 3'
expect_deny 'echo one
git push'
expect_deny 'echo one
gh pr create --fill'
expect_deny 'git commit -m "wip" && git push origin HEAD'
expect_deny 'git -C x \
  push'
expect_deny 'git \
  push origin main'
expect_deny 'gh pr \
  create --fill'
expect_deny 'gh api \
  --method POST \
  /repos/o/r/pulls \
  -f title=x'
expect_deny "cd x # don't
git push"
expect_deny 'bash <<EOF
git push
EOF'
expect_deny 'sh <<-EOF
	git push origin main
	EOF'
expect_deny 'if true; then git push; fi'
expect_deny 'gh release create v1'
expect_deny 'gh release upload v1 a.zip'
expect_deny 'gh repo create o/r --source . --push'
expect_deny 'gh pr edit 1 --title x'
expect_deny 'gh pr comment 1 -b hi'
expect_deny 'gh pr review 1 --approve'
expect_deny 'gh pr close 1'
expect_deny 'hub pull-request -m x'

echo "== what does not =="
expect_allow 'git status'
expect_allow 'git stash push -u -m "pre-task-start: t1"'
expect_allow 'git commit -m "fix push"'
expect_allow "git commit -m 'git push'"
expect_allow 'git log --grep=push'
expect_allow 'git config push.default current'
expect_allow 'git push --help'
expect_allow 'git push -h'
expect_allow 'git push --dry-run origin main'
expect_allow 'gh pr create --help'
expect_allow 'gh pr view 12'
expect_allow 'gh pr list'
expect_allow 'gh api repos/o/r/pulls'
expect_allow 'gh api -X GET repos/o/r/pulls'
expect_allow 'gh api -X POST repos/o/r/issues'
expect_allow 'bash skills/lib/bin/acfw-spec push my-plan'
expect_allow "grep 'git push' README.md"
expect_allow 'echo git push'
expect_allow "git commit -F- <<'EOF'
docs: how to git push
git push origin main
EOF"
expect_allow 'cat <<EOF
git push origin main
EOF'
expect_allow "git commit -m \"\$(cat <<'EOF'
docs: git push is a person's step
EOF
)\""
expect_allow 'mkdir -p x && touch x/push'
expect_allow "git commit -m 'about \`git push\`'"
expect_allow "git commit -m 'see \$(git push) in the docs'"
expect_allow 'if [ -n "$x" ]; then echo git push is next; fi'
expect_allow 'gh repo create o/r --source .'
expect_allow 'gh repo view o/r'
expect_allow 'gh release view v1'
expect_allow 'cat <<EOF | wc -l
git push
EOF'

echo "== who is stopped, and when =="
rm -f "$LOCK"
guard "$R" agent-1 'git push'
check "subagent, no lock, at the root: allowed"         "allowed"
guard "$W" agent-1 'git push'
check "subagent, no lock, in a task worktree: denied"   "denied"
guard "$W" '' 'git push'
check "main thread, no lock, in a task worktree: allowed (an operator's own session)" "allowed"

echo '{"iteration":1}' > "$LOCK"
guard "$R" agent-1 'git push'
check "subagent, fresh lock: denied"                    "denied"
check "...the reason says a person can clear a dead run" "printf '%s' \"\$OUT\" | grep -q 'the person can remove'"
guard "$R" '' 'git push'
check "main thread, fresh lock: denied"                 "denied"
check "...the reason names the lock"                    "printf '%s' \"\$OUT\" | grep -qF \"$LOCK\""
check "...and says a person can do it themselves"       "printf '%s' \"\$OUT\" | grep -qi 'your own terminal'"

touch -t "$(ago 45)" "$LOCK"
guard "$R" '' 'git push'
check "main thread, lock 45m old: allowed (the 30m window, as /go reads it)" "allowed"
guard "$R" agent-1 'git push'
check "subagent, lock 45m old: denied (a stage outlives the heartbeat)" "denied"

touch -t "$(ago 240)" "$LOCK"
guard "$R" agent-1 'git push'
check "subagent, lock 4h old: denied"                   "denied"

touch -t "$(ago 600)" "$LOCK"
guard "$R" agent-1 'git push'
check "subagent, lock 10h old: allowed (past any run's timeout)" "allowed"
rm -f "$LOCK"

N="$WORK/nonfiles"; git init -q -b trunk "$N"
git -C "$N" config user.email t@t; git -C "$N" config user.name t
mkdir -p "$N/.acfwhip/run"; printf 'ACFW_STORE=multica\n' > "$N/.acfwhip/config"
printf '.acfwhip/run/\n' > "$N/.gitignore"; git -C "$N" add -A; git -C "$N" commit -qm seed
echo '{"iteration":1}' > "$N/.acfwhip/run/acfw-run.json"
guard "$N" agent-1 'git push'
check "a non-files store's lock counts too"             "denied"

echo "== it fails open =="
echo '{"iteration":1}' > "$LOCK"
OUT=$(printf 'not json, but it does say git push' | "$GUARD" 2>/dev/null); RC=$?
check "malformed JSON: allowed"                         "allowed"
OUT=$(printf '' | "$GUARD" 2>/dev/null); RC=$?
check "empty stdin: allowed"                            "allowed"
OUT=$(payload "$R" agent-1 'git push' Write | "$GUARD" 2>/dev/null); RC=$?
check "another tool: allowed"                           "allowed"
PLAIN="$WORK/not-a-repo"; mkdir -p "$PLAIN"
guard "$PLAIN" agent-1 'git push'
check "outside a repo: allowed"                         "allowed"
guard "$WORK/does-not-exist" agent-1 'git push'
check "a cwd that is gone: allowed"                     "allowed"

STUB="$WORK/stub"; mkdir -p "$STUB"
for b in bash cat dirname; do ln -s "$(command -v "$b")" "$STUB/$b"; done
OUT=$(payload "$R" agent-1 'git push' | PATH="$STUB" "$GUARD" 2>/dev/null); RC=$?
check "no python3: allowed"                             "allowed"

echo "== an ordinary command costs no interpreter =="
SPY="$WORK/spy"; mkdir -p "$SPY"
for b in bash cat dirname; do ln -s "$(command -v "$b")" "$SPY/$b"; done
cat > "$SPY/python3" <<EOF
#!/bin/sh
: > "$WORK/python-ran"
EOF
chmod +x "$SPY/python3"
for c in 'git status' 'ls -la' 'npm test' 'git commit -m "wip"'; do
  rm -f "$WORK/python-ran"
  OUT=$(payload "$R" agent-1 "$c" | PATH="$SPY" "$GUARD" 2>/dev/null); RC=$?
  check "no python for: $c"                             "allowed && [ ! -e \"$WORK/python-ran\" ]"
done
rm -f "$WORK/python-ran"
OUT=$(payload "$R" agent-1 'git push' | PATH="$SPY" "$GUARD" 2>/dev/null); RC=$?
check "the spy itself works: a publish verb does reach python" "[ -e \"$WORK/python-ran\" ]"

echo "== it is wired =="
HJ="$ACF_WHIP/hooks/hooks.json"
check "hooks.json registers it for Bash on PreToolUse" \
  "python3 -c 'import json,sys; h=json.load(open(sys.argv[1]))[\"hooks\"][\"PreToolUse\"]; e=[x for x in h if x.get(\"matcher\")==\"Bash\"][0][\"hooks\"][0]; sys.exit(0 if \"publish-guard.sh\" in e[\"command\"] and e.get(\"timeout\",99)<=10 else 1)' \"$HJ\""
check "the handler is executable"                       "[ -x \"$GUARD\" ]"
check "the analyser ships beside it"                    "[ -f \"$ACF_WHIP/hooks/handlers/publish-guard.py\" ]"
LIBMIN=$(. "$ACF_WHIP/skills/lib/acfw-git.sh"; printf '%s' "$ACFW_RUN_LOCK_FRESH_MIN")
check "its main-thread window is the lock's own window" "grep -qE '^MAIN_WINDOW_MIN = $LIBMIN\$' \"$ACF_WHIP/hooks/handlers/publish-guard.py\""

echo
echo "phase25-publish-guard: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
