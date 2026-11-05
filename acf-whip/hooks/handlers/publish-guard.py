#!/usr/bin/env python3
"""ACF Whip publish guard: decide whether one Bash command publishes, and whether that is allowed now.

Reached only from publish-guard.sh, and only for a command that mentions a publishing word. Standard
library only. Every failure of its own prints nothing, which allows the call: a broken guard must never
take Bash away from a session.

A regex over the command cannot do this. `git stash push`, `git commit -m "fix push"`, a heredoc commit
body and `git config push.default` all contain the words, and `git -C x push`, `env A=1 git push` and
`bash -c 'git push'` hide them. So the command is tokenised, split into simple commands, and each one is
read as what it runs.
"""
import json
import os
import re
import shlex
import subprocess
import sys
import time

# A subagent is a worker of the run, and a worker's stage can outlast the lock's heartbeat by hours, so a
# worker stops at the in-progress timeout's default rather than at the window a new /go uses.
WORKER_WINDOW_H = 8
# The main thread gets the window a new /go uses (ACFW_RUN_LOCK_FRESH_MIN): past it, a stopped run no
# longer speaks for this checkout, and an operator's session should not be told otherwise.
MAIN_WINDOW_MIN = 30

PUNCTUATION = "();<>|&\n"
# What follows one of these is the command itself.
KEYWORDS = {"command", "builtin", "exec", "nohup", "time", "then", "do", "else", "elif", "if", "while", "until",
            "!", "{", "}"}
# These take options and values first (`xargs -n 1 git push`, `timeout 60 git push`), so the search runs
# on to the first word this guard knows. `xargs echo git push` over-matches, which only costs a denial.
WRAPPERS = {"env", "nice", "ionice", "sudo", "xargs", "stdbuf", "timeout"}
SHELLS = {"bash", "sh", "zsh", "dash", "ksh"}
RUNNABLE = {"git", "gh", "glab", "hub", "eval"} | SHELLS
GIT_OPTS_WITH_VALUE = {"-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env"}
GH_OPTS_WITH_VALUE = {"-R", "--repo", "--hostname"}
ASSIGNMENT = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*=")
HEREDOC = re.compile(r"(?<!<)<<-?[ \t]*(['\"]?)([A-Za-z_][A-Za-z0-9_]*)\1([^\n]*)\n(.*?)^[ \t]*\2[ \t]*$", re.S | re.M)
SHELL_BEFORE = re.compile(r"(?:^|[;&|(]\s*)(?:\S*/)?(?:bash|sh|zsh|dash|ksh)(?:\s+-\S+)*\s*$")
SHELL_AFTER = re.compile(r"\|\s*(?:\S*/)?(?:bash|sh|zsh|dash|ksh)\b")
SINGLE_QUOTED = re.compile(r"'[^']*'")
COMMENT_LINE = re.compile(r"^[ \t]*#.*$", re.M)
HELP = {"--help", "-h"}
GH_PR_WRITES = {"create", "merge", "ready", "edit", "close", "reopen", "review", "comment"}


def substitutions(command):
    """The inside of every $(...) and `...`. Double quotes do not stop a substitution, so these are read
    raw; single quotes do, and a commit message may well quote the very command it describes."""
    command = SINGLE_QUOTED.sub("''", command)
    found = []
    i = 0
    while i < len(command) - 1:
        if command[i] == "$" and command[i + 1] == "(":
            depth, j = 1, i + 2
            while j < len(command) and depth:
                depth += {"(": 1, ")": -1}.get(command[j], 0)
                j += 1
            found.append(command[i + 2:j - 1] if depth == 0 else command[i + 2:])
            i = j
        else:
            i += 1
    found.extend(re.findall(r"`([^`]*)`", command))
    return found


def simple_commands(command):
    lex = shlex.shlex(command, posix=True, punctuation_chars=PUNCTUATION)
    lex.whitespace = " \t\r"
    lex.whitespace_split = True
    lex.commenters = ""
    segment = []
    for token in lex:
        if token and all(c in PUNCTUATION for c in token):
            if segment:
                yield segment
            segment = []
        else:
            segment.append(token)
    if segment:
        yield segment


def git_verb(args):
    i = 0
    while i < len(args) and args[i].startswith("-"):
        i += 2 if args[i] in GIT_OPTS_WITH_VALUE else 1
    if i >= len(args):
        return None
    sub, rest = args[i], args[i + 1:]
    if HELP & set(rest):
        return None
    if sub == "push":
        if {"--dry-run", "-n"} & set(rest):
            return None
        return "git push"
    if sub == "send-pack":
        return "git send-pack"
    if sub in ("subtree", "lfs") and rest[:1] == ["push"]:
        return "git %s push" % sub
    return None


def positional(args, opts_with_value):
    out, i = [], 0
    while i < len(args):
        if args[i].startswith("-"):
            i += 2 if args[i] in opts_with_value else 1
        else:
            out.append(args[i])
            i += 1
    return out


def gh_verb(args):
    if HELP & set(args):
        return None
    words = positional(args, GH_OPTS_WITH_VALUE)
    if words[:1] == ["pr"] and words[1:2] and words[1] in GH_PR_WRITES:
        return "gh pr %s" % words[1]
    if words[:1] == ["release"] and words[1:2] and words[1] in ("create", "upload"):
        return "gh release %s" % words[1]
    if words[:2] == ["repo", "create"] and "--push" in args:
        return "gh repo create --push"
    if words[:1] == ["api"] and any("pulls" in w for w in words[1:]):
        method = None
        for i, a in enumerate(args):
            if a in ("-X", "--method") and i + 1 < len(args):
                method = args[i + 1]
            elif a.startswith("--method="):
                method = a.split("=", 1)[1]
            elif a.startswith("-X") and len(a) > 2:
                method = a[2:]
        has_fields = any(a in ("-f", "-F", "--field", "--raw-field", "--input") or
                         a.startswith(("--field=", "--raw-field=", "--input=")) for a in args)
        # gh api turns into a POST by itself once it is given a field.
        if (method or ("POST" if has_fields else "GET")).upper() in ("POST", "PATCH", "PUT"):
            return "gh api (write to pulls)"
    return None


def glab_verb(args):
    if HELP & set(args):
        return None
    words = positional(args, {"-R", "--repo"})
    if words[:1] == ["mr"] and words[1:2] and words[1] in ("create", "merge"):
        return "glab mr %s" % words[1]
    return None


def verb_of(segment, depth):
    i = 0
    while i < len(segment) and ASSIGNMENT.match(segment[i]):
        i += 1
    if i >= len(segment):
        return None
    name = os.path.basename(segment[i])
    if name in KEYWORDS:
        return verb_of(segment[i + 1:], depth)
    if name in WRAPPERS:
        for j in range(i + 1, len(segment)):
            if os.path.basename(segment[j]) in RUNNABLE:
                return verb_of(segment[j:], depth)
        return None
    args = segment[i + 1:]
    if name == "git":
        return git_verb(args)
    if name == "gh":
        return gh_verb(args)
    if name == "glab":
        return glab_verb(args)
    if name == "hub":
        return "hub %s" % args[0] if args[:1] and args[0] in ("pull-request", "push") and not HELP & set(args) else None
    if name == "eval":
        return first_verb(" ".join(args), depth + 1)
    if name in SHELLS:
        for j, a in enumerate(args):
            if re.match(r"^-[a-zA-Z]*c[a-zA-Z]*$", a) and j + 1 < len(args):
                return first_verb(args[j + 1], depth + 1)
    return None


def segments_of(command):
    try:
        return list(simple_commands(command))
    except ValueError:
        # An unbalanced quote, usually an apostrophe in a comment. One bad line must not hide the others.
        segments = []
        for line in command.split("\n"):
            try:
                segments.extend(simple_commands(line))
            except ValueError:
                pass
        return segments


def first_verb(command, depth=0):
    if depth > 4:
        return None
    command = command.replace("\\\n", " ")  # a line continuation is one command, not two
    scripts = []

    def strip_heredoc(m):
        # A heredoc's body is data, unless it is being fed to a shell. Then it is the command.
        line_start = m.string.rfind("\n", 0, m.start()) + 1
        if SHELL_BEFORE.search(m.string[line_start:m.start()]) or SHELL_AFTER.search(m.group(3)):
            scripts.append(m.group(4))
        return m.group(3)

    command = HEREDOC.sub(strip_heredoc, command)
    command = COMMENT_LINE.sub("", command)
    for inner in scripts + substitutions(command):
        verb = first_verb(inner, depth + 1)
        if verb:
            return verb
    for segment in segments_of(command):
        verb = verb_of(segment, depth)
        if verb:
            return verb
    return None


def run(args, cwd):
    env = {k: v for k, v in os.environ.items() if k != "ACFW_TRUNK_ROOT"}
    return subprocess.run(args, cwd=cwd, env=env, capture_output=True, text=True, timeout=5)


def age_text(seconds):
    minutes = int(seconds // 60)
    return "%dh" % (minutes // 60) if minutes >= 120 else "%dm" % minutes


def deny(reason):
    print(json.dumps({"hookSpecificOutput": {
        "hookEventName": "PreToolUse",
        "permissionDecision": "deny",
        "permissionDecisionReason": reason,
    }}))


def main():
    data = json.load(sys.stdin)
    if data.get("tool_name") != "Bash":
        return
    command = (data.get("tool_input") or {}).get("command")
    if not isinstance(command, str):
        return
    verb = first_verb(command)
    if not verb:
        return

    cwd = data.get("cwd") or os.getcwd()
    if not os.path.isdir(cwd):
        return
    here = os.path.dirname(os.path.abspath(__file__))
    store = os.path.join(here, "..", "..", "skills", "lib", "bin", "acfw-store")
    info = run(["bash", store, "info"], cwd)
    if info.returncode != 0:
        return
    info = json.loads(info.stdout)
    root, lock = info["trunkRoot"], info["runLock"]

    top = run(["git", "rev-parse", "--show-toplevel"], cwd)
    in_task_worktree = top.returncode == 0 and os.path.realpath(top.stdout.strip()) != os.path.realpath(root)
    try:
        age = max(0, time.time() - os.stat(lock).st_mtime)
    except OSError:
        age = None

    subagent = bool(data.get("agent_id"))
    window = WORKER_WINDOW_H * 3600 if subagent else MAIN_WINDOW_MIN * 60
    live = age is not None and age < window
    if not live and not (subagent and in_task_worktree):
        return

    if live:
        why = "a /go run is live in this checkout (%s was written %s ago)" % (lock, age_text(age))
        dead = " If that run is dead, remove %s." % lock
    else:
        why = "this agent is working in a task worktree of %s" % root
        dead = ""
    if subagent:
        # Says what a person can do, and is not an instruction to this agent, which must not clear a lock.
        tail = "Commit locally and say so in your notes; do not look for another way to publish."
        if live:
            tail += " If no run is live, the person can remove %s." % lock
    else:
        tail = "Publishing is a person's step: run it from your own terminal." + dead
    deny("acf-whip: %s, and nothing publishes during a run, so `%s` is denied. %s" % (why, verb, tail))


if __name__ == "__main__":
    try:
        main()
    except Exception:  # fail open: see the module docstring
        pass
    sys.exit(0)
