#!/usr/bin/env bash
# publish-guard.sh: acf-whip's PreToolUse hook on Bash. Denies publishing during a /go run.
#
# It runs on EVERY Bash call of every session with acf-whip enabled, so an ordinary command costs a
# string test and nothing else: no JSON parse, no interpreter, no git call. Only a command that mentions
# a publishing word reaches publish-guard.py, which tokenises it and decides. The two regexes below read
# the raw JSON, where a newline is the two characters \n, so a command after one starts with "ngh".
#
# Any failure of its own exits 0 with no output, so a broken guard can never take Bash away from a
# session. This stops a model following instructions; it is not a sandbox (make pr and git aliases pass).
input=$(cat) || exit 0
case "$input" in
  *push*|*send-pack*|*glab*|*pull-request*) ;;
  *)
    gh_re='(^|[^[:alnum:]_-]|\\[nt])gh[[:space:]\\]'
    [[ "$input" =~ $gh_re ]] || exit 0 ;;
esac
command -v python3 >/dev/null 2>&1 || exit 0
printf '%s' "$input" | python3 "${BASH_SOURCE[0]%/*}/publish-guard.py" 2>/dev/null
exit 0
