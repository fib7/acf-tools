# acf-mission-control changelog

All notable changes to acf-mission-control. The format loosely follows Keep a Changelog.

## 1.4.0: honest gauges, the signals Claude Code now sends, out of your committed files

### Fixed

- **The cache read `cold` for subscribers whose cache was still warm.** The indicator assumed a
  five-minute cache. A Claude subscription's main conversation is cached for an hour, so every
  subscriber saw `○ cold` after five idle minutes. The HUD now shows Claude Code's own
  `prompt_cache` state (v2.1.251+). On older clients it estimates with one hour when it sees
  subscription rate limits, five minutes otherwise.
- **The context gauge measured the wrong limit.** It showed the share of the full window, while
  Claude Code compacts earlier:
  - at about 967k on native-1M models;
  - wherever `/autocompact`, `autoCompactWindow` or `CLAUDE_CODE_AUTO_COMPACT_WINDOW` sets it.

  A 1M model set to compact at 300k read `29%` in green one prompt before compaction. The gauge now
  measures against the compact point (see Changed).
- **The installer overrode your status line and committed it for your team.** It wrote
  `statusLine` into `.claude/settings.json`. That file is shared, and project settings outrank user
  settings, so in every repository it silently replaced the status line you set in
  `~/.claude/settings.json`. See Changed.
- **Upgrades wrote `status-line.py.bak`, and edits to `CONFIG` were lost with it.** No backup is
  written now. Options live in `/config` and survive upgrades. When an upgrade replaces a copy whose
  `CONFIG` you edited, the session-start message lists each edit and the option to set instead.
  `price_map: False` is still carried forward.
- **Exclude entries were written for the wrong path when the project was reached through a
  symlink.** This was found by the new tests on macOS's `/var` → `/private/var`. Git reports the
  resolved top level, so the relative path climbed out with `../..` and matched nothing. Both
  sides are resolved now.
- **Per-session state lived in `/tmp` under predictable names and was never cleaned.** It moved
  to `~/.cache/acf-mission-control/state/` (mode 0700). It is pruned after a week and rewritten
  only when something changed. `/tmp/mc-*` files left by older builds are removed once they have
  been idle for a day.
- **One malformed field no longer blanks the status line.** A wrong-typed field, an odd transcript
  record, or a half-written character in acf-whip's state now costs only its own segment or row.
  Before, it crashed the script.
- **Requests over 200k input tokens were billed at the base rate.** This applied where the rate
  table publishes a long-context tier (some Bedrock models). Those tiers are kept now, and the
  cached table refreshes once to pick them up.

### Changed

- **The context gauge is a trend.**
  - `ctx ▂▂▂▂▃▃▃▄ 142k → compact @967k`: one bar per recent prompt, with its height measured against
    the compact point on a square-root scale.
  - A compaction shows as a drop.
  - The compact point comes from the env var, then the `compact_at` option, then `modelSettings`
    and `autoCompactWindow`, then the documented default, held to 100k–1M as Claude Code does.
- **Install footprint.**
  - The status line is configured in `.claude/settings.local.json`, never in the committed
    `settings.json`, and both local files go into `.git/info/exclude` unless git already ignores
    or tracks them.
  - It no longer installs over a status line in your user or managed settings unless
    `replace_user_statusline` is on. It never replaces a team's committed one.
  - An install from an earlier build moves out of `settings.json` once.
  - It changes only what it wrote. A status line is Mission Control's only if its command is exactly
    `.claude/scripts/status-line.py`. A script at that path without the version marker is never
    replaced. A settings file that isn't valid JSON is left alone. Settings are written atomically,
    with non-ASCII text kept as written.
- **Options are rows in `/config`** (`userConfig`), replacing edits to the script's `CONFIG`
  block. Option pickers need Claude Code 2.1.271 or later, and older clients cannot load the plugin.
  The status line reads your answers from `pluginConfigs` on every render. They are per user:
  Claude Code reads `pluginConfigs` from user and managed settings only. Managed settings win, so an
  organization's `price_map` off holds.
- **Git is one call.** One `git status --porcelain=v2 --branch` with `GIT_OPTIONAL_LOCKS=0`
  replaces four calls. It adds ahead/behind, untracked and conflicted counts and a detached-HEAD
  commit, and it no longer takes `index.lock`.
- The separate window segment (`200k`/`1M`) is gone: the compact point carries that information.
  CONFIG keys `git_dirty`, `single_line`, `bar_width` and `cache_ttl` became the `git`, `layout`
  and `spark_width` options. The cache TTL now comes from Claude Code.

### Added

- **Prompt cache.**
  - A countdown to cold (`● 52m`).
  - When cold or under two minutes from it, what the rebuild costs at the cache-write rate
    (`○ cold · rebuild ≈$1.84`).
  - The likely cause of a miss in the last 10 minutes.
- **Rate limits.**
  - A reset countdown (`5h 62% ↻1h40m`).
  - Color from a projection of your pace, and when it reaches 100% before the reset, the time you
    hit it (`5h 50% → 100% ~14:20`).
- **Gateway spend limit**: `spend $314/$500 mo`.
- **Badges**: `ϟfast`, the effort level, a non-default output style, and `@agent`.
- **The open PR or merge request**, clickable through OSC 8 and colored by review state.
- **acf-whip run status**: `⟳ auto r2/3` while an autopilot run is on, and `▶ /go it4` while `/go`
  is running. It reads two small files with no git, and it is absent without acf-whip.
- **Fits the terminal.** It reads `COLUMNS` and drops the lowest-priority segments first, never
  cutting one in half. A limit you are about to hit and a cold cache are kept the longest.
  `layout: auto` switches to one line under 100 columns.
- **Subagent rows**: a `subagentStatusLine` for the agent panel. Each row shows status, type,
  model, a context trend against the agent's window, elapsed time and the description. It has no
  dollar figure, because a row's token count can't be priced honestly.
- `--preview` renders every theme and both sample sessions at the current `COLUMNS` without touching
  any state.
- **A test suite**: `tests/`, 72 tests, run with
  `uv run --no-project python -m unittest discover -s acf-mission-control/tests`.

## 1.3.5: open source under Apache-2.0

- **Relicensed under the Apache License 2.0.** acf-mission-control was proprietary and view-only;
  you can now use, modify and redistribute it under Apache-2.0. `LICENSE` holds the full text and
  `plugin.json` declares `Apache-2.0`. The status line script is unchanged, so an installed
  `.claude/scripts/status-line.py` is not refreshed.

## 1.3.1: the self-priced figure covers the whole session

1.3.0 added self-pricing so proxied models would stop reading `$0.00`. An audit before release showed
the figure could still be wrong, sometimes by 4x and sometimes still zero. This release fixes what it
can and marks the figure with `?` where it can't.

- **Subagent and workflow tokens are counted.** They live in sibling transcripts under
  `<transcript>/subagents/`, not in the transcript itself, so the previous total skipped them even
  though the code said it counted them. On a workflow-heavy session they can be several times the
  main thread: one measured session read `≈$6.03` when its real cost was `$25.71`. `scan_usage` now folds
  in every sibling transcript and keeps a byte cursor per file, so the scan stays incremental.
- **A zero rate no longer prices anything.** `distill_prices` kept any entry whose `input`/`output`
  costs were present, even at `0.0`, so free and placeholder tiers survived: 130 of them in a current
  table, 9 sharing a basename with a real model. A collision produced a confident `≈$0.00` that
  suppressed Claude Code's own figure, which is the exact bug self-pricing was added to remove.
  Distillation now drops such entries, and `session_cost` refuses to count one as priced even when it
  comes from an older cache.
- **Substituted cache rates are flagged.** 72% of published entries carry no cache-read price and
  90% none for cache writes, while cache reads are ~90%+ of a session's tokens. Billing them at the
  input rate is the only estimate available, and it overstates by ~4x, so it now raises the `?`
  marker instead of passing as fully priced. Gateway-served Claude ids hit this today
  (`databricks/databricks-claude-*`, `gmi/anthropic/claude-*`, `bedrock/*/anthropic.claude-*`, …):
  they resolve to their own entries, so the fallback that prefers a more complete entry never
  applies to them.
- **Speed multipliers are applied.** Rate tables publish `provider_specific_entry`
  (e.g. `{"us": 1.1, "fast": 2.0}`), and fast mode bills the same model at double. Totals are now
  bucketed per `(model, speed)`, and each bucket is priced with its own multiplier.
- **Context-window variants resolve.** `claude-opus-5[1m]` matched nothing, so a 1M-context session
  priced at `$0` with a silent `?`. A trailing bracket marks a variant of the same model, so when the
  exact id finds no entry, the lookup now retries with the bracket stripped.
- **JSONL is split on newlines only.** `str.splitlines()` also breaks on U+2028/U+2029/U+0085, which
  JSON encoders emit raw inside strings. A record containing one was torn into unparseable fragments,
  and because the byte offset still advanced, it was lost for good.
- **requestId dedup is exact.** The 64-entry ring could roll past an id and count it twice. Seen ids
  are now kept in full (bounded far above any real session).
- **The rate-table refresh runs the plugin's own script.** `setup-statusline.py` called
  `--refresh-prices` on the installed copy, and any copy older than 1.3.0 has no such flag. The call
  fell through to the renderer, failed on empty stdin, and the cache never refreshed. Nothing
  reported the failure.

## 1.3.0: self-priced session cost

Claude Code only knows rates for models it ships, so anything behind a gateway
(`nebius/zai-org/GLM-5.2`, `zai-org/GLM-5.2`) reported `$0.00` whatever it spent. The HUD now prices
the session itself: it sums the token usage in the transcript and multiplies it by LiteLLM's rate
table. Usage is deduplicated by `requestId`, because Claude Code writes one record per content block
and repeats the full usage in each, which makes a naive sum 3-4x too high. The table is cached under
`~/.cache/acf-mission-control/` and refreshed daily in a detached process, so the status line never
blocks on the network.

- Provider prefixes are treated as routing: segments are stripped left to right until an entry
  matches, then the bare model name is looked up wherever it is published.
- Self-priced figures are marked `≈`; a trailing `?` flags tokens spent at unknown rates.
- `--price-check <model-id>` shows the resolved entry; `--refresh-prices` forces a fetch.
- `CONFIG["price_aliases"]` pins a model id to a rate-table key; `price_map: False` reverts to Claude
  Code's own figure and stops all network access.
- With no cached table, the segment falls back to Claude Code's own figure.

## 1.2.0: sleek monochrome glyphs, themeable, colored anchors

The default glyph set is now monochrome geometric Unicode that needs no special font. Themes:
`sleek` (default), `emoji` (the original pictographs), `nerd` (Nerd Font), `text` (no icons).

## 1.1.0: modern two-line HUD, semantic color, cache warmth, self-upgrade

Two-line layout, a fuel gauge that knows about 1M-context models, per-model colors, a prompt-cache
warmth indicator, and the `SessionStart` self-upgrade that keeps `.claude/scripts/status-line.py`
in sync with the shipped plugin.
