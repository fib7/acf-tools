"""Tests for hooks/handlers/setup-statusline.py (acf-mission-control 1.4.0).

Run: uv run python -m unittest discover -s acf-mission-control/tests
Each test runs the real hook as a subprocess against a temp git repo, a temp home and a temp
cache. Price mapping is switched off through the option env var, so nothing reaches the network.
"""

import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
import unittest.mock

HERE = os.path.dirname(os.path.abspath(__file__))
PLUGIN = os.path.normpath(os.path.join(HERE, ".."))
HOOK = os.path.join(PLUGIN, "hooks", "handlers", "setup-statusline.py")
SCRIPT_REL = os.path.join(".claude", "scripts", "status-line.py")

OLD_COPY = '''#!/usr/bin/env python3
# mission-control-version: 1.3.1
CONFIG = {
    "cost": True,
    "git_dirty": True,
    "glyphs": "nerd",      # changed by the user
    "single_line": True,   # changed by the user
    "cache_ttl": 300,
    "price_map": False,
    "price_aliases": {},
}
'''


class Hook(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="mc-setup-")
        self.repo = os.path.join(self.tmp, "repo")
        self.home = os.path.join(self.tmp, "home")
        self.legacy = os.path.join(self.tmp, "legacy-tmp")
        for d in (self.repo, self.home, self.legacy):
            os.makedirs(d)
        # Git must not see the machine's global ignore file: Claude Code adds
        # .claude/settings.local.json to it, which would hide what the hook does.
        self.git_env = dict(os.environ, HOME=self.home, XDG_CONFIG_HOME=self.home,
                            GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1")
        subprocess.run(["git", "init", "-q", self.repo], check=True, env=self.git_env)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def run_hook(self, **options):
        env = {k: v for k, v in self.git_env.items()
               if not k.startswith("CLAUDE_PLUGIN_OPTION_")}
        env.update({
            "CLAUDE_PLUGIN_ROOT": PLUGIN, "CLAUDE_PROJECT_DIR": self.repo,
            "CLAUDE_CONFIG_DIR": self.home, "XDG_CACHE_HOME": os.path.join(self.tmp, "cache"),
            "MC_MANAGED_SETTINGS": "", "MC_LEGACY_TMP": self.legacy,
            "CLAUDE_PLUGIN_OPTION_PRICE_MAP": "false",
        })
        for key, value in options.items():
            env["CLAUDE_PLUGIN_OPTION_" + key.upper()] = value
        proc = subprocess.run([sys.executable, HOOK], input=json.dumps({"cwd": self.repo}),
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                              universal_newlines=True, env=env, timeout=30)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        return json.loads(proc.stdout)["systemMessage"] if proc.stdout.strip() else ""

    def path(self, rel):
        return os.path.join(self.repo, rel)

    def read_json(self, rel):
        with open(self.path(rel)) as fh:
            return json.load(fh)

    def write(self, rel, text, root=None):
        path = os.path.join(root or self.repo, rel)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w") as fh:
            fh.write(text)
        return path

    def exclude(self):
        with open(self.path(".git/info/exclude")) as fh:
            return fh.read()

    # ------------------------------------------------------------------ #
    def test_fresh_install_goes_to_personal_settings(self):
        msg = self.run_hook()
        self.assertIn("installed", msg)
        local = self.read_json(".claude/settings.local.json")
        self.assertEqual(local["statusLine"]["command"], ".claude/scripts/status-line.py")
        self.assertEqual(local["statusLine"]["refreshInterval"], 30)
        self.assertEqual(local["subagentStatusLine"]["command"],
                         ".claude/scripts/status-line.py --subagents")
        self.assertFalse(os.path.exists(self.path(".claude/settings.json")))
        self.assertTrue(os.access(self.path(SCRIPT_REL), os.X_OK))
        self.assertIn("/.claude/settings.local.json", self.exclude())
        self.assertIn("/.claude/scripts/status-line.py", self.exclude())
        status = subprocess.run(["git", "-C", self.repo, "status", "--porcelain"],
                                stdout=subprocess.PIPE, universal_newlines=True,
                                env=self.git_env).stdout
        self.assertEqual(status, "")
        self.assertEqual(self.run_hook(), "")          # idempotent and quiet
        self.assertEqual(self.exclude().count("/.claude/settings.local.json"), 1)

    def test_your_own_status_line_is_respected(self):
        self.write("settings.json", json.dumps({"statusLine": {"type": "command",
                                                               "command": "mine.sh"}}),
                   root=self.home)
        msg = self.run_hook()
        self.assertIn("own status line", msg)
        self.assertFalse(os.path.exists(self.path(".claude/settings.local.json")))
        self.assertFalse(os.path.exists(self.path(SCRIPT_REL)))
        self.assertEqual(self.run_hook(), "")          # told once per project

    def test_replace_option_installs_over_it(self):
        self.write("settings.json", json.dumps({"statusLine": {"type": "command",
                                                               "command": "mine.sh"}}),
                   root=self.home)
        self.run_hook(replace_user_statusline="true")
        self.assertIn("statusLine", self.read_json(".claude/settings.local.json"))

    def test_replace_option_read_from_plugin_configs(self):
        self.write("settings.json", json.dumps({
            "statusLine": {"type": "command", "command": "mine.sh"},
            "pluginConfigs": {"acf-mission-control@acf-tools": {
                "options": {"replace_user_statusline": True}}}}), root=self.home)
        self.run_hook()
        self.assertIn("statusLine", self.read_json(".claude/settings.local.json"))

    def test_earlier_install_moves_out_of_committed_settings(self):
        self.write(".claude/settings.json", json.dumps({
            "permissions": {"allow": ["Bash(ls)"]},
            "statusLine": {"type": "command", "command": ".claude/scripts/status-line.py",
                           "padding": 0, "refreshInterval": 30}}))
        self.write(SCRIPT_REL, OLD_COPY.replace("1.3.1", "1.4.0"))
        msg = self.run_hook()
        self.assertIn("moved the status line", msg)
        self.assertEqual(self.read_json(".claude/settings.json"),
                         {"permissions": {"allow": ["Bash(ls)"]}})
        self.assertEqual(self.read_json(".claude/settings.local.json")["statusLine"]["command"],
                         ".claude/scripts/status-line.py")

    def test_team_status_line_is_never_replaced(self):
        team = {"statusLine": {"type": "command", "command": "tools/team-line.sh"}}
        self.write(".claude/settings.json", json.dumps(team))
        self.run_hook()
        self.assertEqual(self.read_json(".claude/settings.json"), team)
        self.assertFalse(os.path.exists(self.path(".claude/settings.local.json")))

    def test_upgrade_writes_no_bak_and_lists_edits(self):
        self.write(SCRIPT_REL, OLD_COPY)
        self.write(".claude/settings.local.json", json.dumps({"statusLine": {
            "type": "command", "command": ".claude/scripts/status-line.py"}}))
        msg = self.run_hook()
        self.assertIn("upgraded v1.3.1→v1.4.0", msg)
        self.assertIn("glyphs='nerd' (set glyphs in /config)", msg)
        self.assertIn('single_line=True (set layout to "one-line" in /config)', msg)
        self.assertIn("kept your price_map: False", msg)
        self.assertNotIn("cache_ttl", msg)              # unchanged default
        self.assertFalse(os.path.exists(self.path(SCRIPT_REL + ".bak")))
        with open(self.path(SCRIPT_REL)) as fh:
            new = fh.read()
        self.assertIn("# mission-control-version: 1.4.0", new)
        self.assertIn('"price_map": False', new)

    def test_never_downgrades(self):
        pinned = OLD_COPY.replace("1.3.1", "9.9.9")
        self.write(SCRIPT_REL, pinned)
        self.write(".claude/settings.local.json", json.dumps({"statusLine": {
            "type": "command", "command": ".claude/scripts/status-line.py"}}))
        self.run_hook()
        with open(self.path(SCRIPT_REL)) as fh:
            self.assertEqual(fh.read(), pinned)

    def test_subagent_rows_off_removes_only_ours(self):
        self.run_hook()
        self.run_hook(subagent_rows="false")
        self.assertNotIn("subagentStatusLine", self.read_json(".claude/settings.local.json"))
        local = self.read_json(".claude/settings.local.json")
        local["subagentStatusLine"] = {"type": "command", "command": "mine.sh"}
        self.write(".claude/settings.local.json", json.dumps(local))
        self.run_hook(subagent_rows="false")
        self.assertEqual(self.read_json(".claude/settings.local.json")["subagentStatusLine"],
                         {"type": "command", "command": "mine.sh"})

    def test_already_ignored_files_are_not_added(self):
        self.write(".gitignore", ".claude/settings.local.json\n")
        self.run_hook()
        self.assertNotIn("/.claude/settings.local.json", self.exclude())
        self.assertIn("/.claude/scripts/status-line.py", self.exclude())

    def test_someone_elses_script_at_our_path_is_never_touched(self):
        own = "#!/bin/sh\necho my line\n"
        self.write(SCRIPT_REL, own)
        self.write("settings.json", json.dumps({"statusLine": {
            "type": "command", "command": "python3 .claude/scripts/status-line.py"}}),
            root=self.home)
        self.run_hook(replace_user_statusline="true")
        with open(self.path(SCRIPT_REL)) as fh:
            self.assertEqual(fh.read(), own)
        self.assertFalse(os.path.exists(self.path(".claude/settings.local.json")))

    def test_a_similar_team_command_is_not_ours(self):
        team = {"statusLine": {"type": "command", "command": "sh .claude/scripts/status-line.py"}}
        self.write(".claude/settings.json", json.dumps(team))
        self.run_hook()
        self.assertEqual(self.read_json(".claude/settings.json"), team)
        self.assertFalse(os.path.exists(self.path(".claude/settings.local.json")))

    def test_a_similar_personal_command_is_not_ours(self):
        mine = {"statusLine": {"type": "command",
                               "command": "~/dotfiles/scripts/status-line.py --compact"}}
        self.write(".claude/settings.local.json", json.dumps(mine))
        self.assertEqual(self.run_hook(), "")
        self.assertEqual(self.read_json(".claude/settings.local.json"), mine)
        self.assertFalse(os.path.exists(self.path(SCRIPT_REL)))

    def test_malformed_personal_settings_are_left_alone(self):
        broken = '{"permissions": {"allow": ["Bash(npm test)"]},}'
        self.write(".claude/settings.local.json", broken)
        self.run_hook()
        with open(self.path(".claude/settings.local.json")) as fh:
            self.assertEqual(fh.read(), broken)

    def test_migration_keeps_non_ascii_text(self):
        self.write(".claude/settings.json", json.dumps({
            "env": {"GREETING": "héllo"},
            "statusLine": {"type": "command", "command": ".claude/scripts/status-line.py"}},
            ensure_ascii=False))
        self.run_hook()
        with open(self.path(".claude/settings.json"), encoding="utf-8") as fh:
            self.assertIn("héllo", fh.read())

    def test_undecodable_files_do_not_fail_the_hook(self):
        with open(self.path(".git/info/exclude"), "ab") as fh:
            fh.write(b"# caf\xe9\n")
        self.run_hook()                                 # run_hook asserts exit 0
        self.assertIn("statusLine", self.read_json(".claude/settings.local.json"))

    def test_monorepo_subdirectory_is_excluded_once(self):
        sub = os.path.join(self.repo, "svc", "api")
        os.makedirs(sub)
        root = self.repo
        self.repo = sub
        try:
            self.run_hook()
            self.run_hook()
        finally:
            self.repo = root
        text = self.exclude()
        self.assertEqual(text.count("/svc/api/.claude/settings.local.json"), 1)
        self.assertEqual(text.count("/svc/api/.claude/scripts/status-line.py"), 1)

    def test_tracked_script_is_not_excluded(self):
        self.write(SCRIPT_REL, OLD_COPY.replace("1.3.1", "1.4.0"))
        subprocess.run(["git", "-C", self.repo, "add", SCRIPT_REL], check=True, env=self.git_env)
        self.run_hook()
        self.assertNotIn("/.claude/scripts/status-line.py", self.exclude())
        self.assertIn("/.claude/settings.local.json", self.exclude())

    def test_housekeeping_spares_live_legacy_files(self):
        old = self.write("mc-cost-old", "{}", root=self.legacy)
        live = self.write("mc-statusline-live", "x", root=self.legacy)
        other = self.write("unrelated", "x", root=self.legacy)
        os.utime(old, (time.time() - 3 * 86400,) * 2)
        state = self.write("acf-mission-control/state/stale.cost", "{}",
                           root=os.path.join(self.tmp, "cache"))
        os.utime(state, (time.time() - 8 * 86400,) * 2)
        self.run_hook()
        self.assertFalse(os.path.exists(old))
        self.assertFalse(os.path.exists(state))
        self.assertTrue(os.path.exists(live))
        self.assertTrue(os.path.exists(other))


class Options(unittest.TestCase):
    """The hook's own option lookup, in process (the refresh it gates runs detached)."""

    def setUp(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location("mc_setup", HOOK)
        self.mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.mod)

    def test_managed_beats_user_and_env_beats_both(self):
        managed = {"pluginConfigs": {"acf-mission-control@acf-tools": {
            "options": {"price_map": False}}}}
        user = {"pluginConfigs": {"acf-mission-control@acf-tools": {
            "options": {"price_map": True, "subagent_rows": False}}}}
        env = {k: v for k, v in os.environ.items() if not k.startswith("CLAUDE_PLUGIN_OPTION_")}
        with unittest.mock.patch.dict(os.environ, env, clear=True):
            self.assertIs(self.mod.plugin_option("price_map", user, managed), False)
            self.assertIs(self.mod.plugin_option("subagent_rows", user, managed), False)
            self.assertIsNone(self.mod.plugin_option("glyphs", user, managed))
            os.environ["CLAUDE_PLUGIN_OPTION_PRICE_MAP"] = "true"
            self.assertEqual(self.mod.plugin_option("price_map", user, managed), "true")

    def test_exact_command_match(self):
        ours = self.mod.is_ours
        self.assertTrue(ours({"command": ".claude/scripts/status-line.py"}))
        self.assertTrue(ours({"command": "./.claude/scripts/status-line.py"}))
        self.assertTrue(ours({"command": ".claude/scripts/status-line.py --subagents"}, True))
        for other in ("sh .claude/scripts/status-line.py", "~/x/scripts/status-line.py",
                      ".claude/scripts/status-line.py --compact", 5):
            self.assertFalse(ours({"command": other}), other)
        self.assertFalse(ours({"command": ".claude/scripts/status-line.py --subagents"}))


if __name__ == "__main__":
    unittest.main()
