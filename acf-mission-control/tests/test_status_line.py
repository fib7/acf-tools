"""Tests for hooks/handlers/status-line.py (acf-mission-control 1.4.0).

Run: uv run python -m unittest discover -s acf-mission-control/tests
Every render runs with NO_COLOR, a fixed clock (MC_NOW, TZ=UTC), a temp cache and an empty
managed-settings path, so nothing reads or writes outside a temp directory.
"""

import importlib.util
import io
import json
import os
import shutil
import sys
import tempfile
import time
import unittest
from contextlib import redirect_stdout
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(HERE, "..", "hooks", "handlers", "status-line.py")
NOW = 1767225600.0  # 2026-01-01T00:00:00Z


def load_module():
    spec = importlib.util.spec_from_file_location("mc_status_line", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


MC = load_module()


class Env(unittest.TestCase):
    """A temp home, cache and clock for every test."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="mc-test-")
        self.env = mock.patch.dict(os.environ, {
            "NO_COLOR": "1", "MC_NOW": str(NOW), "TZ": "UTC", "COLUMNS": "200",
            "XDG_CACHE_HOME": os.path.join(self.tmp, "cache"),
            "CLAUDE_CONFIG_DIR": os.path.join(self.tmp, "home"),
            "MC_MANAGED_SETTINGS": "",
        })
        self.env.start()
        os.environ.pop("CLAUDE_CODE_AUTO_COMPACT_WINDOW", None)
        # Never reach the network: a stale or missing price map would spawn a real fetch.
        self.no_fetch = mock.patch.object(MC, "spawn_refresh", lambda: None)
        self.no_fetch.start()
        if hasattr(time, "tzset"):
            time.tzset()
        MC._PRICES.clear()
        self.cfg = dict(MC.CONFIG)
        MC.apply_style(self.cfg)

    def tearDown(self):
        self.no_fetch.stop()
        self.env.stop()
        if hasattr(time, "tzset"):
            time.tzset()
        MC._PRICES.clear()
        shutil.rmtree(self.tmp, ignore_errors=True)

    def write(self, rel, text):
        path = os.path.join(self.tmp, rel)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(text)
        return path

    def prices(self, models):
        self.write("cache/acf-mission-control/prices.json",
                   json.dumps({"fetched": int(NOW), "v": MC.PRICE_FORMAT, "models": models}))
        MC._PRICES.clear()

    def render(self, data, **kw):
        kw.setdefault("user_settings", {})
        kw.setdefault("git", dict(MC.GIT_EMPTY))
        return MC.render(data, self.cfg, NOW, **kw)


def assistant(request_id, model="claude-opus-5-5", **usage):
    return json.dumps({"type": "assistant", "requestId": request_id,
                       "message": {"model": model, "usage": usage}}, ensure_ascii=False)


# --------------------------------------------------------------------------- #
class Pricing(Env):
    MODELS = {
        "claude-opus-5-5": {"i": 5e-6, "o": 25e-6, "r": 0.5e-6, "w": 6.25e-6, "w1h": 10e-6},
        "free/placeholder": {"i": 0.0, "o": 0.0},
        "bedrock/long-model": {"i": 3e-6, "o": 15e-6, "iL": 6e-6, "oL": 22.5e-6},
    }

    def transcript(self, lines, sub=None):
        path = self.write("proj/sess.jsonl", "\n".join(lines) + "\n")
        for rel, sub_lines in (sub or {}).items():
            self.write("proj/sess/subagents/" + rel, "\n".join(sub_lines) + "\n")
        return path

    def test_dedup_subagents_and_line_separators(self):
        self.prices(self.MODELS)
        path = self.transcript(
            [assistant("r1", input_tokens=1000, output_tokens=100),
             assistant("r1", input_tokens=1000, output_tokens=100),   # same request, 2nd block
             json.dumps({"type": "assistant", "requestId": "r2", "message": {
                 "model": "claude-opus-5-5", "content": "a b",
                 "usage": {"input_tokens": 2000}}}, ensure_ascii=False)],
            sub={"workflows/wf_1/agent-a.jsonl": [assistant("r3", output_tokens=1000)]})
        cost, unpriced = MC.session_cost(path, "s1")
        expected = 3000 * 5e-6 + 100 * 25e-6 + 1000 * 25e-6
        self.assertAlmostEqual(cost, expected)
        self.assertFalse(unpriced)

    def test_odd_shaped_records_are_skipped(self):
        self.prices(self.MODELS)
        path = self.transcript([
            json.dumps({"type": "assistant", "requestId": "b", "message": {
                "model": "claude-opus-5-5",
                "usage": {"input_tokens": 5, "server_tool_use": "n/a"}}}),
            json.dumps({"type": "assistant", "requestId": "c", "message": "text"}),
            json.dumps({"type": "assistant", "requestId": "d", "message": {
                "model": "claude-opus-5-5", "usage": {"input_tokens": "many",
                                                      "cache_creation": 4}}}),
            assistant("e", output_tokens=1000)])
        cost, _ = MC.session_cost(path, "odd")
        self.assertAlmostEqual(cost, 5 * 5e-6 + 1000 * 25e-6)

    def test_dedup_evicts_the_oldest_ids(self):
        self.prices(self.MODELS)
        lines = [assistant("req-%03d" % i, output_tokens=1) for i in range(60)]
        path = self.transcript(lines)
        with mock.patch.object(MC, "DEDUP_WINDOW", 50):
            MC.session_cost(path, "dd")
            with open(MC.state_path("dd", "cost")) as fh:
                kept = json.load(fh)["req"]
        self.assertEqual(kept, ["req-%03d" % i for i in range(10, 60)])

    def test_zero_rate_entry_is_not_priced(self):
        self.prices(self.MODELS)
        path = self.transcript([assistant("r1", model="placeholder", input_tokens=500)])
        cost, unpriced = MC.session_cost(path, "s2")
        self.assertIsNone(cost)
        self.assertTrue(unpriced)

    def test_long_context_requests_bill_their_tier(self):
        self.prices(self.MODELS)
        path = self.transcript([
            assistant("r1", model="long-model", input_tokens=250000, output_tokens=1000),
            assistant("r2", model="long-model", input_tokens=1000, output_tokens=1000)])
        cost, _ = MC.session_cost(path, "s3")
        expected = 250000 * 6e-6 + 1000 * 22.5e-6 + 1000 * 3e-6 + 1000 * 15e-6
        self.assertAlmostEqual(cost, expected)

    def test_state_from_before_tiers_still_prices(self):
        self.prices(self.MODELS)
        path = self.transcript([assistant("r1", input_tokens=1)])
        state = MC.state_path("s4", "cost")
        with open(state, "w") as fh:
            json.dump({"path": path, "files": {path: {"ino": os.stat(path).st_ino,
                                                      "offset": os.path.getsize(path)}},
                       "req": ["r1"], "tok": {"claude-opus-5-5\tstandard": {"o": 1000}}}, fh)
        cost, _ = MC.session_cost(path, "s4")
        self.assertAlmostEqual(cost, 1000 * 25e-6)

    def test_state_is_rewritten_only_when_a_cursor_moved(self):
        self.prices(self.MODELS)
        path = self.transcript([assistant("r1", input_tokens=10)])
        MC.session_cost(path, "s5")
        state = MC.state_path("s5", "cost")
        os.utime(state, (NOW - 999, NOW - 999))
        MC.session_cost(path, "s5")
        self.assertEqual(int(os.path.getmtime(state)), int(NOW - 999))

    def test_state_lives_in_the_private_cache_not_tmp(self):
        path = MC.state_path("abc/../x", "cost")
        self.assertTrue(path.startswith(os.path.join(self.tmp, "cache")))
        self.assertNotIn("/../", path)
        self.assertEqual(os.stat(os.path.dirname(path)).st_mode & 0o777, 0o700)

    def test_older_price_map_format_is_stale(self):
        self.write("cache/acf-mission-control/prices.json",
                   json.dumps({"fetched": int(time.time()), "models": {"m": {"i": 1}}}))
        MC._PRICES.clear()
        self.assertTrue(MC.prices_stale(86400))


# --------------------------------------------------------------------------- #
class Context(Env):
    def data(self, used, window=1000000, pid="p1", model="claude-opus-5-5[1m]"):
        return {"session_id": "ctx", "prompt_id": pid,
                "model": {"id": model, "display_name": "Opus"},
                "context_window": {"context_window_size": window, "total_input_tokens": used,
                                   "used_percentage": used * 100 // window,
                                   "current_usage": {"input_tokens": 1}}}

    def test_native_1m_compacts_at_967k_by_default(self):
        self.assertEqual(MC.resolve_compact(self.data(1), self.cfg, [{}]), 967000)
        self.assertEqual(MC.resolve_compact(self.data(1, window=200000), self.cfg, [{}]), 200000)

    def test_autocompact_setting_moves_the_point(self):
        user = {"modelSettings": {"claude-opus-5-5": {"autoCompactWindow": 300000}}}
        self.assertEqual(MC.resolve_compact(self.data(1), self.cfg, [None, user]), 300000)
        top = {"autoCompactWindow": 400000}
        self.assertEqual(MC.resolve_compact(self.data(1), self.cfg, [top, user]), 400000)
        auto = {"modelSettings": {"claude-opus-5-5": {"autoCompactWindow": "auto"}}}
        self.assertEqual(MC.resolve_compact(self.data(1), self.cfg, [auto, user]), 967000)

    def test_env_beats_option_beats_settings(self):
        # Claude Code: the env var beats the command, the --autocompact flag and the setting;
        # compact_at stands in for the flag.
        user = {"autoCompactWindow": 300000}
        cfg = dict(self.cfg, compact_at="250")          # bare 100-1000 means thousands
        self.assertEqual(MC.resolve_compact(self.data(1), cfg, [user]), 250000)
        with mock.patch.dict(os.environ, {"CLAUDE_CODE_AUTO_COMPACT_WINDOW": "500k"}):
            self.assertEqual(MC.resolve_compact(self.data(1), cfg, [user]), 500000)
        cfg = dict(self.cfg, compact_at="5M")
        self.assertEqual(MC.resolve_compact(self.data(1), cfg, [user]), 1000000)  # held to 1M
        cfg = dict(self.cfg, compact_at="50")             # held to the 100k minimum
        self.assertEqual(MC.resolve_compact(self.data(1), cfg, [user]), 100000)

    def test_date_suffixed_model_matches_its_setting(self):
        user = {"modelSettings": {"claude-sonnet-4-5": {"autoCompactWindow": 300000}}}
        for model in ("claude-sonnet-4-5@20250929", "claude-sonnet-4-5-20250929",
                      "claude-sonnet-4-5[1m]"):
            self.assertEqual(MC.resolve_compact(self.data(1, model=model), self.cfg, [user]),
                             300000, model)

    def test_gauge_reads_against_the_compact_point(self):
        # 1.3.5 read this as 29% green: compaction was one prompt away.
        user = {"modelSettings": {"claude-opus-5-5": {"autoCompactWindow": 300000}}}
        line = self.render(self.data(290000), user_settings=user, samples=[290000])[1]
        self.assertIn("ctx █ 290k → compact @300k", line)

    def test_number_and_duration_formats(self):
        self.assertEqual(MC.fmt_tok(999500), "1M")
        self.assertEqual(MC.fmt_tok(999499), "999k")
        self.assertEqual(MC.fmt_duration(-5000), "0m")

    def test_sparkline_is_square_root_scaled(self):
        self.assertEqual(MC.spark_char(142000 / 967000.0), "▄")
        self.assertEqual(MC.spark_char(188000 / 200000.0), "█")
        self.assertEqual(MC.spark_char(0), "▁")

    def test_one_sample_per_prompt_and_compaction_drops_kept(self):
        state = {}
        self.assertTrue(MC.record_sample(state, self.data(10000, pid="a"), 10000, 8))
        MC.record_sample(state, self.data(12000, pid="a"), 12000, 8)
        MC.record_sample(state, self.data(20000, pid="b"), 20000, 8)
        MC.record_sample(state, self.data(5000, pid="b"), 5000, 8)    # compaction mid-prompt
        self.assertEqual(state["s"], [12000, 20000, 5000])
        for i in range(10):
            MC.record_sample(state, self.data(6000 + i, pid="c%d" % i), 6000 + i, 4)
        self.assertEqual(len(state["s"]), 4)

    def test_null_usage_records_nothing(self):
        data = self.data(50000)
        data["context_window"]["current_usage"] = None
        self.assertFalse(MC.record_sample({}, data, 50000, 8))

    def test_samples_persist_per_session(self):
        self.render(self.data(30000, pid="a"), samples=None)
        line = self.render(self.data(90000, pid="b"), samples=None)[1]
        self.assertIn("ctx ▂▃ 90k", line)


# --------------------------------------------------------------------------- #
class Cache(Env):
    def test_prompt_cache_warm_countdown(self):
        data = {"prompt_cache": {"warm": True, "caching_observed": True, "ttl": "1h",
                                 "expires_at": NOW + 52 * 60}}
        segs = MC.cache_segments(data, self.cfg, NOW, {})
        self.assertEqual(segs[0][1], "● 52m")
        self.assertLess(segs[0][0], 50)

    def test_cold_shows_rebuild_cost_at_the_ttl_rate(self):
        self.prices({"claude-opus-5-5": {"i": 5e-6, "o": 25e-6, "w": 6.25e-6, "w1h": 10e-6}})
        data = {"model": {"id": "claude-opus-5-5"},
                "prompt_cache": {"warm": False, "caching_observed": True, "ttl": "1h",
                                 "expires_at": None, "recache_tokens_if_cold": 200000,
                                 "last_miss_at": NOW - 60,
                                 "last_miss_cause": {"causes": ["tools_changed"]}}}
        segs = MC.cache_segments(data, self.cfg, NOW, {})
        self.assertEqual(segs[0][1], "○ cold · rebuild ≈$2.00")
        self.assertEqual(segs[1][1], "miss tools_changed")
        self.assertGreater(segs[0][0], 80)

    def test_rebuild_bills_the_long_tier_and_fast_mode(self):
        self.prices({"claude-x": {"i": 3e-6, "o": 15e-6, "w": 3.75e-6, "wL": 7.5e-6,
                                  "m": {"fast": 2.0}}})
        data = {"model": {"id": "claude-x"}, "fast_mode": True,
                "prompt_cache": {"warm": False, "ttl": "5m", "recache_tokens_if_cold": 500000}}
        self.assertEqual(MC.cache_segments(data, self.cfg, NOW, {})[0][1],
                         "○ cold · rebuild ≈$7.50")

    def test_unpriced_rebuild_shows_tokens(self):
        data = {"prompt_cache": {"warm": True, "ttl": "5m", "expires_at": NOW + 30,
                                 "recache_tokens_if_cold": 45000}}
        self.assertEqual(MC.cache_segments(data, self.cfg, NOW, {})[0][1],
                         "◐ <1m · rebuild 45k")

    def test_caching_off_hides_the_segment(self):
        data = {"prompt_cache": {"caching_observed": False}}
        self.assertEqual(MC.cache_segments(data, self.cfg, NOW, {}), [])

    def test_fallback_uses_the_subscription_ttl(self):
        # 1.3.5 hardcoded 5 minutes and showed "cold" here, while a subscriber's main
        # conversation is cached for an hour.
        path = self.write("t.jsonl", "")
        os.utime(path, (NOW - 600, NOW - 600))
        data = {"transcript_path": path, "rate_limits": {"five_hour": {"used_percentage": 3}}}
        self.assertEqual(MC.cache_segments(data, self.cfg, NOW, {})[0][1], "● warm")
        del data["rate_limits"]
        self.assertEqual(MC.cache_segments(data, self.cfg, NOW, {})[0][1], "○ cold")


# --------------------------------------------------------------------------- #
class Limits(Env):
    def test_reset_countdown_within_pace(self):
        win = {"used_percentage": 20, "resets_at": NOW + 100 * 60}
        prio, text = MC.rate_segment("5h", win, 5 * 3600, NOW)
        self.assertEqual(text, "5h 20% ↻1h40m")
        self.assertLess(prio, 50)

    def test_projection_names_when_you_hit_the_limit(self):
        win = {"used_percentage": 50, "resets_at": NOW + 200 * 60}   # 100 min in, 50% used
        prio, text = MC.rate_segment("5h", win, 5 * 3600, NOW)
        self.assertEqual(text, "5h 50% → 100% ~01:40")
        self.assertEqual(prio, 90)

    def test_no_projection_early_in_the_window(self):
        win = {"used_percentage": 9, "resets_at": NOW + 290 * 60}
        self.assertEqual(MC.rate_segment("5h", win, 5 * 3600, NOW)[1], "5h 9% ↻4h50m")

    def test_spend_limit(self):
        spend = {"used_percentage": 63, "resets_at": NOW + 12 * 86400,
                 "used_usd": 314.12, "limit_usd": 500, "period": "monthly"}
        self.assertEqual(MC.spend_segment(spend, NOW)[1], "spend $314/$500 mo")
        self.assertEqual(MC.spend_segment({"used_percentage": 95, "resets_at": NOW + 3600},
                                          NOW), (88, "spend 95% ↻1h"))


# --------------------------------------------------------------------------- #
class Layout(Env):
    FULL = {
        "session_id": "lay", "model": {"id": "claude-opus-5-5", "display_name": "Opus"},
        "workspace": {"current_dir": "/w/acf-tools"},
        "context_window": {"context_window_size": 200000, "total_input_tokens": 50000},
        "cost": {"total_cost_usd": 1.5, "total_duration_ms": 600000,
                 "total_lines_added": 3, "total_lines_removed": 1},
        "fast_mode": True, "effort": {"level": "high"}, "output_style": {"name": "default"},
        "pr": {"number": 7, "url": "https://example.com/pr/7", "review_state": "approved"},
    }

    def test_wide_two_lines(self):
        line1, line2 = self.render(self.FULL)
        self.assertEqual(MC.ESCAPES.sub("", line1), "◆ Opus · ϟfast high · ▸ acf-tools · #7")
        self.assertIn("\033]8;;https://example.com/pr/7\a#7\033]8;;\a", line1)
        self.assertTrue(line2.startswith("ctx 50k → compact @200k · $1.50"))

    def test_narrow_drops_by_priority_never_mid_segment(self):
        with mock.patch.dict(os.environ, {"COLUMNS": "40"}):
            lines = self.render(self.FULL)
        self.assertEqual(len(lines), 1)
        self.assertEqual(lines[0], "◆ Opus · ctx 50k → compact @200k")

    def test_width_ignores_escapes_and_counts_wide_glyphs(self):
        self.assertEqual(MC.visible_width("\033[92mab\033[0m"), 2)
        self.assertEqual(MC.visible_width(MC.link("#7", "https://x.y")), 2)
        self.assertEqual(MC.visible_width("🚀a"), 3)

    def test_layout_option(self):
        cfg = dict(self.cfg, layout="one-line")
        self.assertEqual(len(MC.render(self.FULL, cfg, NOW, user_settings={},
                                       git=dict(MC.GIT_EMPTY))), 1)
        with mock.patch.dict(os.environ, {"COLUMNS": "80"}):
            cfg = dict(self.cfg, layout="two-line")
            self.assertEqual(len(MC.render(self.FULL, cfg, NOW, user_settings={},
                                           git=dict(MC.GIT_EMPTY))), 2)


# --------------------------------------------------------------------------- #
class Config(Env):
    def test_managed_options_beat_the_users(self):
        managed = self.write("managed.json", json.dumps({"pluginConfigs": {
            "acf-mission-control@acf-tools": {"options": {"price_map": False, "cost": False}}}}))
        user = {"pluginConfigs": {"acf-mission-control@my-fork": {"options": {
            "glyphs": "nerd", "price_map": True, "ctx_warn": "60",
            "price_aliases": "a/b=c, bad, x=y", "unknown": 1}}}}
        with mock.patch.dict(os.environ, {"MC_MANAGED_SETTINGS": managed}):
            cfg = MC.load_config(user)
        self.assertEqual(cfg["glyphs"], "nerd")
        self.assertFalse(cfg["price_map"])          # an organization's opt-out holds
        self.assertFalse(cfg["cost"])
        self.assertEqual(cfg["ctx_warn"], 60)
        self.assertEqual(cfg["price_aliases"], {"a/b": "c", "x": "y"})
        self.assertNotIn("unknown", cfg)

    def test_coerce_rejects_unusable_values(self):
        self.assertTrue(MC.coerce(True, "yes"))
        self.assertTrue(MC.coerce(True, "maybe"))
        self.assertEqual(MC.coerce(70, "nan"), 70)
        self.assertEqual(MC.coerce(5.0, "7"), 7.0)


# --------------------------------------------------------------------------- #
class Git(Env):
    def test_porcelain_v2(self):
        info = MC.parse_porcelain("\n".join([
            "# branch.oid 0123456789abcdef", "# branch.head main", "# branch.ab +2 -1",
            "1 M. N... 100644 100644 100644 a b f1", "1 .M N... 100644 100644 100644 a b f2",
            "1 MM N... 100644 100644 100644 a b f3", "2 R. N... 100644 100644 100644 a b R100 n o",
            "u UU N... 1 2 3 4 a b c f4", "? new.txt", "? other.txt"]))
        self.assertEqual(info, {"branch": "main", "ahead": 2, "behind": 1, "staged": 3,
                                "modified": 2, "untracked": 2, "conflicts": 1})

    def test_detached_head_shows_the_commit(self):
        info = MC.parse_porcelain("# branch.oid 0123456789abcdef\n# branch.head (detached)")
        self.assertEqual(info["branch"], "@0123456")

    def test_branch_segment(self):
        seg = MC.branch_segment({}, dict(MC.GIT_EMPTY, branch="main", ahead=2, modified=1,
                                         untracked=3, conflicts=1))
        self.assertEqual(seg, "⎇ main ↑2 ✎1 ?3 !1")


# --------------------------------------------------------------------------- #
class Acf(Env):
    def test_state_with_a_split_character_still_reads(self):
        # GNU cut -c counts bytes, so acf-whip can write half of a multibyte character.
        proj = os.path.join(self.tmp, "proj")
        path = os.path.join(proj, ".acfwhip", "run", "autopilot", "state")
        os.makedirs(os.path.dirname(path))
        with open(path, "wb") as fh:
            fh.write(b"state=running\nround=1\nrounds=2\nissued_text=/whip \xe3\x81\n")
        self.assertEqual(MC.acf_segment(proj, NOW), "⟳ auto r1/2")

    def test_absent_is_hidden(self):
        self.assertIsNone(MC.acf_segment(os.path.join(self.tmp, "proj"), NOW))

    def test_autopilot_and_live_go(self):
        proj = os.path.join(self.tmp, "proj")
        self.write("proj/.acfwhip/run/autopilot/state",
                   "state=running\nround=2\nrounds=3\nround=9\n")
        lock = self.write("proj/.backlog/.acfw-run.json", '{"iteration":4,"mode":"default"}')
        os.utime(lock, (NOW - 60, NOW - 60))
        self.assertEqual(MC.acf_segment(proj, NOW), "⟳ auto r2/3 ▶ /go it4")
        os.utime(lock, (NOW - 3600, NOW - 3600))
        self.write("proj/.acfwhip/run/autopilot/state", "state=paused\nround=1\nrounds=3\n")
        self.assertEqual(MC.acf_segment(proj, NOW), "‖ auto r1/3 paused")
        self.write("proj/.acfwhip/run/autopilot/state", "state=done\n")
        self.assertIsNone(MC.acf_segment(proj, NOW))


# --------------------------------------------------------------------------- #
class Badges(Env):
    def test_default_output_style_is_quiet(self):
        self.assertIsNone(MC.badges_segment({"output_style": {"name": "default"}}))
        self.assertEqual(
            MC.badges_segment({"fast_mode": True, "effort": {"level": "max"},
                               "output_style": {"name": "challenger"},
                               "agent": {"name": "reviewer"}}),
            "ϟfast max challenger @reviewer")

    def test_merge_request_prefix(self):
        seg = MC.pr_segment({"pr": {"number": 3, "kind": "mr"}})
        self.assertEqual(MC.ESCAPES.sub("", seg), "!3")


# --------------------------------------------------------------------------- #
class Subagents(Env):
    def test_rows_are_json_with_no_dollar_figure(self):
        data = {"columns": 70, "tasks": [
            {"id": "t1", "agentType": "whippet", "status": "running",
             "model": "claude-sonnet-5-5", "contextWindowSize": 200000, "tokenCount": 50000,
             "tokenSamples": [10000, 50000], "startTime": (NOW - 192) * 1000,
             "description": "a long description that will not fit in seventy columns at all"},
            {"agentType": "no-id"},
        ]}
        rows = MC.subagent_rows(data, self.cfg, NOW)
        self.assertEqual(len(rows), 1)
        row = json.loads(rows[0])
        self.assertEqual(row["id"], "t1")
        self.assertTrue(row["content"].startswith("● whippet sonnet · ▂▅ 50k/200k · 3m · a long"))
        self.assertTrue(row["content"].endswith("…"))
        self.assertLessEqual(MC.visible_width(row["content"]), 70)
        self.assertNotIn("$", row["content"])

    def test_bad_input_prints_nothing(self):
        out = io.StringIO()
        with mock.patch.object(sys, "stdin", io.StringIO("not json")), redirect_stdout(out):
            MC.subagents_main()
        self.assertEqual(out.getvalue(), "")


class Malformed(Env):
    """Every field Claude Code documents, with the wrong type: the HUD must still print."""

    BAD = [
        {"session_id": 123}, {"session_id": ["x"]}, {"model": {"display_name": 5}},
        {"model": {"display_name": {}}}, {"model": {"display_name": 0}},
        {"workspace": {"current_dir": 5}}, {"workspace": {"project_dir": 5}}, {"cwd": 5},
        {"worktree": {"branch": 5}}, {"workspace": {"git_worktree": 5}},
        {"pr": {"number": 1, "review_state": ["approved"]}},
        {"rate_limits": {"spend_limit": {"used_percentage": 5, "used_usd": 1,
                                         "limit_usd": 2, "period": ["monthly"]}}},
        {"transcript_path": 5}, {"transcript_path": True}, {"transcript_path": ["a"]},
        {"model": {"id": 5}, "prompt_cache": {"warm": False, "recache_tokens_if_cold": 9}},
        {"prompt_id": ["p"], "context_window": {"total_input_tokens": 5,
                                                "current_usage": {}}},
        {"context_window": "full"}, {"rate_limits": {"five_hour": "lots"}},
        {"context_window": {"context_window_size": -5, "total_input_tokens": 100}},
        {"prompt_cache": {"last_miss_at": NOW, "last_miss_cause": {"causes": [{}, 3]}}},
        {"effort": {"level": ["high"]}, "output_style": {"name": 4}, "agent": {"name": []}},
    ]

    def run_main(self, text):
        out = io.StringIO()
        with mock.patch.object(sys, "stdin", io.StringIO(text)), redirect_stdout(out):
            MC.main()
        return out.getvalue()

    def test_wrong_types_never_blank_the_hud(self):
        for payload in self.BAD:
            data = dict(payload)
            data.setdefault("session_id", "bad")
            with self.subTest(payload=payload):
                self.assertTrue(self.run_main(json.dumps(data)).strip())

    def test_a_non_positive_window_reads_as_the_default(self):
        data = {"context_window": {"context_window_size": -5, "total_input_tokens": 100}}
        self.assertEqual(MC.resolve_compact(data, self.cfg, [{}]), 200000)

    def test_nan_and_infinity_read_as_null(self):
        text = ('{"session_id":"n","context_window":{"context_window_size":NaN,'
                '"total_input_tokens":Infinity},"cost":{"total_cost_usd":NaN,'
                '"total_duration_ms":-Infinity}}')
        self.assertIn("ctx", self.run_main(text))

    def test_one_bad_subagent_keeps_the_other_rows(self):
        data = {"columns": 80, "tasks": [
            {"id": "bad", "model": 5, "status": ["running"], "tokenSamples": 7},
            {"id": "ok", "agentType": "whippet", "status": "running", "tokenCount": 10}]}
        rows = [json.loads(r)["id"] for r in MC.subagent_rows(data, self.cfg, NOW)]
        self.assertIn("ok", rows)
        self.assertEqual(MC.subagent_rows({"tasks": 3}, self.cfg, NOW), [])

    def test_wide_columns_truncate_in_linear_time(self):
        start = time.time()
        MC.truncate("x" * 20000, 8000)
        self.assertLess(time.time() - start, 0.5)


class Preview(Env):
    def test_preview_runs_without_state_or_git(self):
        out = io.StringIO()
        with mock.patch.object(MC, "git_info", side_effect=AssertionError("git called")), \
                redirect_stdout(out):
            self.assertEqual(MC.preview(), 0)
        self.assertIn("[text] gateway, 200k model, near compaction", out.getvalue())
        self.assertFalse(os.path.exists(os.path.join(self.tmp, "cache", "acf-mission-control",
                                                     "state", "preview.hud")))


if __name__ == "__main__":
    unittest.main()
