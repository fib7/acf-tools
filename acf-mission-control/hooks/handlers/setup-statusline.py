#!/usr/bin/env python3
"""ACF Mission Control - Self-Upgrading Installer

Runs on every SessionStart. Keeps the repo-local `.claude/scripts/status-line.py` in sync with
the version shipped by the plugin, and keeps Mission Control out of the files a team shares:

1. The status line is configured in `.claude/settings.local.json` (personal, never committed),
   not in `.claude/settings.json`. An install an earlier build wrote to `settings.json` moves to
   `settings.local.json` once. Both local files are added to `.git/info/exclude` unless git
   already ignores or tracks them, so no tracked file changes.
2. A status line you set yourself, in user or managed settings, is left alone: Mission Control
   installs over it only when the `replace_user_statusline` option is on (/config). A team's
   status line committed in `.claude/settings.json` is never replaced.
3. The local copy follows the `# mission-control-version:` marker (semver compare): installed
   when missing, replaced when the plugin's is newer, never downgraded. No `.bak` is written.
   Before replacing it, the hook lists any CONFIG value the old copy changed, with the /config
   option to set instead, since options now live in /config and survive upgrades. A
   `price_map: False` is carried into the new copy: it is the one setting that stops network
   access, and an upgrade must not silently undo it.
4. The agent panel's rows (`subagentStatusLine`) are set up next to the status line while the
   `subagent_rows` option is on, and removed when it is turned off.
5. The cached LiteLLM rate table is refreshed in the background when stale, unless price
   mapping is off.
6. Per-session state older than a week is pruned, and so are the `/tmp/mc-*` files that builds
   before 1.4.0 left behind once they have been idle for a day.

Non-blocking: any failure exits 0 so a bad upgrade never breaks the session.
"""

import ast
import hashlib
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import time
from pathlib import Path

PLUGIN_ID = "acf-mission-control"
REFRESH_INTERVAL = 30  # seconds; keeps countdowns and the cache indicator current when idle
PRICE_TTL = 86400      # seconds; matches CONFIG["price_ttl"] in status-line.py
STATE_MAX_AGE = 7 * 86400
LEGACY_MAX_IDLE = 86400   # /tmp/mc-* files a pre-1.4.0 copy has not touched for a day
SCRIPT_REL = ".claude/scripts/status-line.py"
STATUS_COMMAND = SCRIPT_REL
SUBAGENT_COMMAND = SCRIPT_REL + " --subagents"

# Defaults of the CONFIG keys that 1.4.0 replaced, so an old copy's edits can be recognised.
LEGACY_DEFAULTS = {"git_dirty": True, "single_line": False, "bar_width": 10, "cache_ttl": 300}

# Where each CONFIG key is set now. None: the key has no /config option.
CONFIG_ROWS = {
    "cost": "cost", "rate_limits": "rate_limits", "git": "git", "git_dirty": "git",
    "cache": "cache", "duration": "duration", "lines": "lines", "badges": "badges",
    "pr": "pr", "acf_status": "acf_status", "glyphs": "glyphs", "layout": "layout",
    "single_line": "layout", "spark_width": "spark_width", "bar_width": "spark_width",
    "ctx_warn": "ctx_warn", "ctx_crit": "ctx_crit", "cost_warn": "cost_warn",
    "cost_crit": "cost_crit", "compact_at": "compact_at", "price_aliases": "price_aliases",
    "color": None, "price_ttl": None, "cache_ttl": None,
}
ROW_NOTES = {
    "color": "set NO_COLOR=1 in your environment instead",
    "cache_ttl": "no longer needed: the TTL now comes from Claude Code",
    "price_ttl": "no option; pin your copy to keep it",
}


def parse_version(text):
    """Extract '# mission-control-version: X.Y.Z' as an int tuple.

    Missing/garbled marker -> (0, 0, 0) so it counts as 'ancient' (upgradeable).
    """
    for line in text.splitlines():
        line = line.strip()
        if line.startswith("# mission-control-version:"):
            raw = line.split(":", 1)[1].strip()
            parts = raw.split(".")
            out = []
            for part in parts[:3]:
                try:
                    out.append(int(part))
                except ValueError:
                    out.append(0)
            while len(out) < 3:
                out.append(0)
            return tuple(out)
    return (0, 0, 0)


# An ACTIVE `price_map` entry: quoted key, any spacing around the colon, on a line that is not a
# comment. A bare substring test both missed `"price_map" : False` and was satisfied by a
# commented-out `# "price_map": False`, which would have suppressed the refresh while the real
# setting was still enabled.
PRICE_MAP_RE = re.compile(r'''^([ \t]*["']price_map["'])([ \t]*:[ \t]*)(True|False)''', re.M)


def price_map_enabled(text):
    """True when the effective config leaves price mapping on (the shipped default)."""
    for m in PRICE_MAP_RE.finditer(text or ""):
        line_start = (text or "").rfind("\n", 0, m.start()) + 1
        if (text or "")[line_start:m.start()].lstrip().startswith("#"):
            continue          # a commented-out entry is not the setting
        return m.group(3) == "True"
    return True               # no entry at all -> shipped default


def config_literal(text):
    """The CONFIG dict a status-line.py copy declares, or None when it can't be read."""
    m = re.search(r"^CONFIG = (\{.*?^\})", text or "", re.M | re.S)
    if not m:
        return None
    try:
        value = ast.literal_eval(m.group(1))
    except (ValueError, SyntaxError):
        return None
    return value if isinstance(value, dict) else None


def customized_keys(old_text, new_text):
    """[(key, value)] the old copy set away from its defaults, price_map excluded (carried)."""
    old = config_literal(old_text)
    new = config_literal(new_text) or {}
    if not old:
        return []
    out = []
    for key, value in old.items():
        if key == "price_map":
            continue
        default = new.get(key, LEGACY_DEFAULTS.get(key))
        if key in new or key in LEGACY_DEFAULTS:
            if value != default:
                out.append((key, value))
    return out


def describe_customized(items):
    parts = []
    for key, value in items:
        row = CONFIG_ROWS.get(key)
        if key == "single_line":
            hint = 'set layout to "one-line" in /config' if value else "layout in /config"
        elif row:
            hint = "set {} in /config".format(row)
        else:
            hint = ROW_NOTES.get(key, "no option")
        parts.append("{}={!r} ({})".format(key, value, hint))
    return "; ".join(parts)


def read_text(path):
    try:
        return path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ""


def read_json(path):
    try:
        with open(path, encoding="utf-8") as fh:
            value = json.load(fh)
    except (OSError, ValueError):
        return None
    return value if isinstance(value, dict) else None


def load_settings(path):
    """(settings, writable). A file that exists but isn't a JSON object is someone's work in
    progress (a trailing comma, a merge conflict): read as empty and never rewritten."""
    if not path.exists():
        return {}, True
    value = read_json(path)
    return (value, True) if value is not None else ({}, False)


def write_json(path, value):
    """Atomic replace, non-ASCII kept as written."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name("{}.{}.tmp".format(path.name, os.getpid()))
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(value, fh, indent=2, ensure_ascii=False)
        fh.write("\n")
    os.replace(str(tmp), str(path))


def claude_config_dir():
    return Path(os.environ.get("CLAUDE_CONFIG_DIR") or Path.home() / ".claude")


def managed_settings_path():
    override = os.environ.get("MC_MANAGED_SETTINGS")
    if override is not None:
        return Path(override) if override else None
    if sys.platform == "darwin":
        return Path("/Library/Application Support/ClaudeCode/managed-settings.json")
    if os.name == "nt":
        return Path(os.environ.get("ProgramFiles") or r"C:\Program Files") / "ClaudeCode" / \
            "managed-settings.json"
    return Path("/etc/claude-code/managed-settings.json")


def plugin_option(name, user_settings, managed=None):
    """A /config option: the hook's CLAUDE_PLUGIN_OPTION_<NAME>, else pluginConfigs in managed
    settings (which win, as everywhere in Claude Code), else the user's, else None."""
    env = os.environ.get("CLAUDE_PLUGIN_OPTION_" + name.upper())
    if env is not None and env != "":
        return env
    for settings in (managed, user_settings):
        configs = (settings or {}).get("pluginConfigs")
        if not isinstance(configs, dict):
            continue
        for key, entry in configs.items():
            if isinstance(key, str) and key.split("@", 1)[0] == PLUGIN_ID and \
                    isinstance(entry, dict) and isinstance(entry.get("options"), dict):
                if name in entry["options"]:
                    return entry["options"][name]
    return None


def as_bool(value, default):
    if isinstance(value, bool):
        return value
    text = str(value).strip().lower() if value is not None else ""
    if text in ("true", "1", "yes", "on"):
        return True
    if text in ("false", "0", "no", "off"):
        return False
    return default


def is_ours(block, subagents=False):
    """Whether a statusLine/subagentStatusLine block is exactly the one this plugin writes.

    Exact, not a substring: `sh .claude/scripts/status-line.py` or
    `~/dotfiles/scripts/status-line.py` is someone else's status line that happens to share a
    file name, and must never be moved, edited or have its script replaced.
    """
    if not isinstance(block, dict) or not isinstance(block.get("command"), str):
        return False
    command = " ".join(block["command"].split())
    if command.startswith("./"):
        command = command[2:]
    return command == (SUBAGENT_COMMAND if subagents else STATUS_COMMAND)


def is_mission_control(text):
    """A copy this plugin wrote: it carries the version marker, or (before 1.1.0) our header."""
    return "# mission-control-version:" in text or "ACF Mission Control" in text


def git(project_dir, *args):
    try:
        proc = subprocess.run(
            ["git", "-C", str(project_dir)] + list(args),
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=5,
        )
        return proc.returncode, proc.stdout.decode("utf-8", "replace").strip()
    except Exception:  # noqa: BLE001 - no git: nothing to exclude from
        return 1, ""


def ensure_excluded(project_dir, rel_paths):
    """Add the local files to .git/info/exclude unless git already ignores or tracks them.

    info/exclude is per-clone and untracked, so this never changes a file the team shares.
    """
    rc, top = git(project_dir, "rev-parse", "--show-toplevel")
    if rc != 0 or not top:
        return []
    rc, exclude = git(project_dir, "rev-parse", "--git-path", "info/exclude")
    if rc != 0 or not exclude:
        return []
    exclude = Path(exclude)
    if not exclude.is_absolute():
        exclude = Path(project_dir) / exclude
    added = []
    # git reports the resolved top level (/private/var/... for /var/... on macOS), so resolve
    # the project side too: a relpath across a symlink climbs out with ../.. and matches nothing.
    # The checks run from the top, where the paths are relative to (a project in a monorepo
    # subdirectory would otherwise miss its own earlier entries and add them again).
    real_top = os.path.realpath(top)
    real_project = os.path.realpath(str(project_dir))
    for rel in rel_paths:
        rel_top = os.path.relpath(os.path.join(real_project, rel), real_top)
        if rel_top.startswith(".."):
            continue          # outside this repository: nothing to exclude
        if git(real_top, "ls-files", "--error-unmatch", "--", rel_top)[0] == 0:
            continue          # tracked on purpose: leave it to the team
        if git(real_top, "check-ignore", "-q", "--", rel_top)[0] == 0:
            continue          # already ignored
        added.append("/" + rel_top.replace(os.sep, "/"))
    if added:
        try:
            exclude.parent.mkdir(parents=True, exist_ok=True)
            existing = read_text(exclude)
            with open(exclude, "a") as fh:
                if existing and not existing.endswith("\n"):
                    fh.write("\n")
                fh.write("# acf-mission-control: personal status line\n")
                fh.write("\n".join(added) + "\n")
        except OSError:
            return []
    return added


def price_cache_dir():
    base = os.environ.get("XDG_CACHE_HOME") or os.path.join(os.path.expanduser("~"), ".cache")
    return Path(base) / "acf-mission-control"


def price_cache_age():
    """Seconds since the LiteLLM price map was cached, or None when absent."""
    try:
        return time.time() - (price_cache_dir() / "prices.json").stat().st_mtime
    except OSError:
        return None


def refresh_price_map(script_path):
    """Refresh the model rate table in the background when it has gone stale.

    Detached on purpose: session start never waits on the network, and the status
    line keeps rendering off the previous cache while this runs.

    Call this with the *plugin's* script, never the installed copy: a local copy
    predating `--refresh-prices` treats the flag as no argument at all, falls
    through to the status-line renderer, fails to parse stdin from DEVNULL and
    exits — so the cache silently never refreshes.
    """
    age = price_cache_age()
    if age is not None and age <= PRICE_TTL:
        return
    try:
        subprocess.Popen(
            [sys.executable or "python3", str(script_path), "--refresh-prices"],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
    except Exception:  # noqa: BLE001 - non-blocking
        pass


def housekeeping(now):
    """Prune week-old session state, and the /tmp files builds before 1.4.0 left behind."""
    state = price_cache_dir() / "state"
    try:
        for entry in state.iterdir():
            try:
                if now - entry.stat().st_mtime > STATE_MAX_AGE:
                    entry.unlink()
            except OSError:
                pass
    except OSError:
        pass
    if not hasattr(os, "getuid"):
        return
    # Only files idle for a day: a session still running an older copy keeps writing its own.
    legacy = os.environ.get("MC_LEGACY_TMP") or "/tmp"
    try:
        names = os.listdir(legacy)
    except OSError:
        return
    for name in names:
        if not (name.startswith("mc-statusline-") or name.startswith("mc-cost-")):
            continue
        path = os.path.join(legacy, name)
        try:
            st = os.lstat(path)
            if st.st_uid == os.getuid() and stat.S_ISREG(st.st_mode) and \
                    now - st.st_mtime > LEGACY_MAX_IDLE:
                os.unlink(path)
        except OSError:
            pass


def first_notice(kind, project_dir):
    """True the first time `kind` is reported for this project, so a notice is not repeated."""
    key = hashlib.sha1("{}:{}".format(kind, project_dir).encode("utf-8")).hexdigest()[:16]
    marker = price_cache_dir() / "notices" / key
    if marker.exists():
        return False
    try:
        marker.parent.mkdir(parents=True, exist_ok=True)
        marker.write_text(str(project_dir) + "\n")
    except OSError:
        pass
    return True


def main():
    try:
        install()
    except Exception as exc:  # noqa: BLE001 - a bad upgrade must never break the session
        print("Mission Control setup failed: {}".format(exc), file=sys.stderr)
    sys.exit(0)


def install():
    try:
        hook_input = json.load(sys.stdin)
    except (json.JSONDecodeError, ValueError):
        hook_input = {}
    if not isinstance(hook_input, dict):
        hook_input = {}

    plugin_root = os.environ.get("CLAUDE_PLUGIN_ROOT")
    if not plugin_root:
        sys.exit(0)
    source_script = Path(plugin_root) / "hooks" / "handlers" / "status-line.py"
    source_text = read_text(source_script)
    if not source_text:
        sys.exit(0)

    project_dir = Path(os.environ.get("CLAUDE_PROJECT_DIR") or hook_input.get("cwd") or ".")
    claude_dir = project_dir / ".claude"
    local_script = project_dir / SCRIPT_REL
    proj_path = claude_dir / "settings.json"
    local_path = claude_dir / "settings.local.json"

    user_settings = read_json(claude_config_dir() / "settings.json") or {}
    managed_path = managed_settings_path()
    managed = (read_json(managed_path) if managed_path else None) or {}
    proj, proj_ok = load_settings(proj_path)
    local, local_ok = load_settings(local_path)
    if not local_ok:
        # Can't add to a file we can't read without destroying it: leave the repo untouched.
        print("Mission Control: .claude/settings.local.json is not valid JSON; left it alone",
              file=sys.stderr)
        sys.exit(0)
    proj_changed = local_changed = False
    notes = []
    # Read the installed copy BEFORE the upgrade overwrites it: the user's `price_map` and any
    # other CONFIG edits live in it, and after the copy below only the plugin default remains.
    local_text = read_text(local_script) if local_script.exists() else ""
    # A file at our path that isn't ours (no marker, no header) belongs to someone else: it is
    # never replaced, a status line pointing at it is never moved or treated as ours, and
    # nothing is installed over it.
    foreign = local_script.exists() and not is_mission_control(local_text)

    # ---- 1. Move an earlier build's install out of the committed settings ----
    if proj_ok and not foreign and is_ours(proj.get("statusLine")):
        block = proj.pop("statusLine")
        proj_changed = True
        if "statusLine" not in local:
            local["statusLine"] = block
            local_changed = True
            notes.append("moved the status line from .claude/settings.json (shared) to "
                         ".claude/settings.local.json (yours)")
        else:
            notes.append("removed the status line from .claude/settings.json (shared); "
                         "your .claude/settings.local.json already sets one")

    # ---- 2. Install, unless you or your team already chose a status line ------
    replace = as_bool(plugin_option("replace_user_statusline", user_settings, managed), False)
    own_line = isinstance(user_settings.get("statusLine"), dict) or \
        isinstance(managed.get("statusLine"), dict)
    skipped = False
    if foreign:
        pass                  # someone else's script at our path: install nothing
    elif "statusLine" in local:
        if is_ours(local["statusLine"]) and "refreshInterval" not in local["statusLine"]:
            local["statusLine"]["refreshInterval"] = REFRESH_INTERVAL
            local_changed = True
    elif "statusLine" in proj:
        pass                  # the team's committed status line: never replaced
    elif own_line and not replace:
        skipped = True
    else:
        local["statusLine"] = {
            "type": "command",
            "command": STATUS_COMMAND,
            "padding": 0,
            "refreshInterval": REFRESH_INTERVAL,
        }
        local_changed = True
    active = is_ours(local.get("statusLine")) and not foreign

    # ---- 3. Agent panel rows, next to the status line ---------------------------
    rows_on = as_bool(plugin_option("subagent_rows", user_settings, managed), True)
    own_rows = any(isinstance(s.get("subagentStatusLine"), dict)
                   for s in (user_settings, managed, proj))
    if rows_on and active and "subagentStatusLine" not in local and not own_rows:
        local["subagentStatusLine"] = {"type": "command", "command": SUBAGENT_COMMAND}
        local_changed = True
    elif not rows_on and is_ours(local.get("subagentStatusLine"), subagents=True):
        del local["subagentStatusLine"]
        local_changed = True

    # ---- 4. The local copy: install, upgrade (no .bak), never downgrade --------
    src_version = parse_version(source_text)
    action = None  # "installed" | (old, new) upgrade tuple | None
    customized = []
    if (active or local_script.exists()) and not foreign:
        if not local_script.exists():
            action = "installed"
        else:
            local_version = parse_version(local_text)
            if src_version > local_version:
                action = (local_version, src_version)
                customized = customized_keys(local_text, source_text)

    if action is not None:
        try:
            local_script.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(str(source_script), str(local_script))
            # CARRY THE OPT-OUT ACROSS THE UPGRADE. price_map lives in the very file the upgrade
            # replaces, so without this the setting survived exactly one session: the next
            # SessionStart read the fresh plugin copy, saw the shipped default, and resumed fetching
            # the rate table. A self-upgrading script must not silently revert the one setting whose
            # entire purpose is to stop it doing something.
            if not price_map_enabled(local_text):
                new_text = read_text(local_script)
                carried = PRICE_MAP_RE.sub(
                    lambda m: "{}{}False".format(m.group(1), m.group(2)), new_text, count=1)
                if carried != new_text:
                    local_script.write_text(carried)
                    notes.append("kept your price_map: False")
            mode = local_script.stat().st_mode
            local_script.chmod(mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
        except Exception as exc:  # noqa: BLE001 - non-blocking
            print("Mission Control upgrade failed: {}".format(exc), file=sys.stderr)
            return

    # ---- 5. Write settings, keep the personal files out of git ---------------
    try:
        if proj_changed:
            write_json(proj_path, proj)
        if local_changed:
            write_json(local_path, local)
    except OSError as exc:
        print("Mission Control settings write failed: {}".format(exc), file=sys.stderr)
        return
    if active:
        ensure_excluded(project_dir, [".claude/settings.local.json", SCRIPT_REL])

    # ---- 6. Rate table and housekeeping --------------------------------------
    # `price_map: False` means "do not price this session", and a user sets it to stop the HUD
    # reaching the network at all, so the refresh honours the effective setting: the /config
    # option when set, else the installed copy's CONFIG, else the shipped default.
    option = plugin_option("price_map", user_settings, managed)
    effective = as_bool(option, price_map_enabled(read_text(local_script) or source_text))
    if effective:
        refresh_price_map(source_script)
    housekeeping(time.time())

    # ---- report ------------------------------------------------------------
    msg = None
    if action == "installed":
        msg = "Mission Control status line installed (.claude/settings.local.json)"
    elif isinstance(action, tuple):
        old, new = action
        msg = "Mission Control upgraded v{}→v{}".format(
            ".".join(map(str, old)), ".".join(map(str, new)))
        if customized:
            msg += ". Your copy's CONFIG edits are not carried over; options live in /config " \
                   "now: " + describe_customized(customized)
    elif skipped and first_notice("skipped", project_dir):
        msg = ("Mission Control did not install: you already have your own status line. "
               "Turn on replace_user_statusline in /config to use Mission Control instead")
    if notes:
        msg = (msg + "; " if msg else "Mission Control: ") + "; ".join(notes)

    if msg:
        print(json.dumps({
            "systemMessage": msg,
            "hookSpecificOutput": {
                "hookEventName": "SessionStart",
                "additionalContext": msg,
            },
        }))


if __name__ == "__main__":
    main()
