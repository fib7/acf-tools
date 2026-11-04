# Mission Control: a status line for Claude Code

A two-line HUD. The first line says who and where: the model, mode badges, the directory, the git
branch, the open PR, and an acf-whip run. The second line says how the session is doing:
- how full the context is, as a trend toward the point where Claude Code compacts;
- what the session costs;
- how long the prompt cache stays warm and what letting it go cold would cost;
- your rate or spend limits, and whether you will hit them before they reset.

It also renders the rows of the agent panel, one per running subagent.

## What it shows

```
◆ Opus [1m] · high challenger · ▸ acf-tools · ⎇ main ↑2 ✎3 ⊕2 · #1234 · ⟳ auto r2/3
ctx ▂▂▂▂▃▃▃▄ 142k → compact @967k · ≈$3.10 · ● 52m · 5h 62% ↻1h40m · 7d 41% ↻4d · 47m · +156/-23
```

| Segment | Source | Notes |
|---------|--------|-------|
| ◆ model | `model.display_name` | Color per family (see below); ` [1m]` on 1M-context models |
| badges | `fast_mode`, `effort.level`, `output_style.name`, `agent.name` | `ϟfast` (it bills 2×), the effort level, an output style other than `default`, `@agent` |
| ▸ dir | `workspace.current_dir` | Basename only |
| ⎇ branch | one `git status --porcelain=v2` | `↑`/`↓` ahead and behind, `✎` modified, `⊕` staged, `?` untracked, `!` conflicted |
| #PR | `pr.number`, `pr.url`, `pr.review_state` | Clickable (OSC 8). Green when approved, red when changes are requested. `!N` for a GitLab merge request |
| acf-whip | `.acfwhip/run/autopilot/state`, `.backlog/.acfw-run.json` | `⟳ auto r2/3` while an autopilot run is on, `▶ /go it4` while `/go` is running (see below) |
| ctx | `context_window.*` plus the auto-compact point | A trend over recent prompts (see [Context](#context-a-trend-toward-compaction)) |
| cost | transcript usage × LiteLLM rates | `≈` marks a self-priced figure; falls back to `cost.total_cost_usd` |
| ● cache | `prompt_cache` | Countdown to cold, the cost of a rebuild, and the cause of a recent miss |
| 5h / 7d | `rate_limits.*` | Usage, reset countdown, and a projection (see [Limits](#limits-where-they-are-heading)) |
| spend | `rate_limits.spend_limit` | Behind a Claude apps gateway: `spend $314/$500 mo` |
| duration | `cost.total_duration_ms` | Session wall-clock |
| +/- lines | `cost.total_lines_added/removed` | Lines changed this session |

Each segment hides itself when its data is absent, and you can turn any of them off in
[`/config`](#options). It fits the terminal by
dropping the least important segments first (see [Fitting the terminal](#fitting-the-terminal)).

## Context: a trend toward compaction

```
ctx ▂▂▂▂▃▃▃▄ 142k → compact @967k      early in a session on a 1M model
ctx ▅▆▇█▁▂▂▃ 61k → compact @967k       the drop is a compaction
```

Each bar is one of your recent prompts. Its height is how far that prompt's context had come toward the
point where Claude Code compacts. The scale is a square root, so early growth is visible and `█`
appears only near compaction. The number is the context now, and the color is how close it is:
yellow from 70% of the compact point, red from 90% (`ctx_warn`, `ctx_crit`).

It measures against the **compact point**, not the full window. Claude Code's `used_percentage`
always measures the whole window, and the docs warn it "doesn't indicate when compaction will run".
Before 1.4.0 this HUD read `29%` in green on a 1M model set to compact at 300k, one prompt before
compaction. The compact point is found in this order:

1. `CLAUDE_CODE_AUTO_COMPACT_WINDOW`, which beats everything else, as in Claude Code;
2. the `compact_at` option, for a window you pass to `claude --autocompact` (the status line can't
   see launch flags);
3. `modelSettings.<model>.autoCompactWindow` (what `/autocompact` saves), then a top-level
   `autoCompactWindow`, from the highest-precedence settings file that sets either (managed,
   local, project, user);
4. the documented default: about 967k on models with a native 1M window, otherwise the window.

Like Claude Code, it holds a window to 100k–1M and to the model's own size.

The trend needs Claude Code to send `prompt_id`, so it starts with your first prompt. Right after
`/compact`, Claude Code sends no usage until the next response, so no sample is recorded for that
moment.

## Prompt cache

Claude Code caches your conversation. Stay idle past the cache's lifetime and your next message
processes and writes the whole conversation again, slower and at the cache-write rate instead of a
cheap cache read. How long that is depends on how you pay: **one hour** for a Claude
subscription's main conversation, **five minutes** with an API key, a cloud provider, or once you
draw on usage credits.

Claude Code reports the real state in `prompt_cache` (v2.1.251 and later), and the HUD shows it:

| Reading | Meaning |
|---------|---------|
| `● 52m` | Warm: 52 minutes until it goes cold |
| `◐ <1m · rebuild ≈$1.84` | Under two minutes left: send something now or pay to rebuild |
| `○ cold · rebuild ≈$1.84` | Cold: the next message re-caches the conversation, at this cost |
| `miss tools_changed` | The cache missed in the last 10 minutes, and this is the likely cause |

The rebuild cost is `recache_tokens_if_cold` at the model's cache-write rate for the current TTL. When
the rate table can't price the model, it shows tokens instead (`rebuild 188k`). On a Claude
subscription the dollar figure is what the rebuild would cost at API prices; what you actually
spend is rate-limit room.

On older clients without `prompt_cache`, the HUD estimates from the time since the last turn, using
one hour when it sees subscription rate limits and five minutes otherwise. Before 1.4.0 it always
used five minutes, so every subscriber saw `cold` after five idle minutes while their cache was
still warm.

## Limits: where they are heading

```
5h 62% ↻1h40m          62% used, the window resets in 1h40m
5h 50% → 100% ~14:20    at this pace you hit the limit at 14:20, before the reset
```

Color follows the projection, not the current percentage: used ÷ elapsed × window length. 62% with
1h40m left is yellow, because at that pace the window ends near 93%. Once the projection reaches
100% before the reset, the segment says when, in red, and stays on screen while lower-priority
segments make room. Under 10% into a window there is too little data, so there is no projection.

Behind a Claude apps gateway with a spend limit, `spend $314/$500 mo` shows the gateway's estimate
and your limit. Until the gateway reports dollars, it shows `spend 63% ↻12d` instead.

## Color

Each hue means one thing, so a problem stands out and routine metadata stays in the background.

| Color | Meaning |
|-------|---------|
| Per-model | Opus magenta, Sonnet cyan, Haiku green, Fable blue, so a session on the wrong model is obvious |
| Green / Yellow / Red | Health: context, cache, limits, cost |
| Anchor glyphs | Line-1 icons keep a fixed hue so each segment is easy to find (line-art themes `sleek`/`nerd`) |
| Dim | Background metadata (separators, directory, duration, the compact point) |

Color never carries information on its own: the numbers and labels say the same thing, so
colorblind users and no-color terminals lose nothing. The script honors the `NO_COLOR` environment
variable.

## Cost that survives a proxy

Claude Code only prices models it ships rates for. Point it at a gateway (LiteLLM, OpenRouter,
Bedrock, a self-hosted endpoint) and `cost.total_cost_usd` reads **$0.00** for the whole session,
whatever you spend.

Mission Control prices the session itself:

1. Rates come from [LiteLLM's model price table](https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json)
   (~2.5k models), distilled to the fields that bill tokens and cached under
   `~/.cache/acf-mission-control/`. The cache refreshes once a day in a detached process, so the
   status line never waits on the network.
2. Provider prefixes are treated as routing: `nebius/zai-org/GLM-5.2` is GLM-5.2 served by nebius.
   Segments are dropped left to right until an entry matches, then the bare model name is looked
   up wherever it's published.
3. Tokens come from the session transcript, deduplicated by request. Claude Code writes one record
   per content block and repeats the whole request's usage in each, so a naive sum overstates cost
   3-4×. Cache reads and 5-minute vs 1-hour cache writes are billed at their own rates.
4. **Subagents count.** Subagent and workflow conversations go to sibling transcripts under
   `<transcript>/subagents/`, and they can cost several times the main thread. Every one is
   scanned, each with its own byte cursor, so the scan stays incremental.
5. **Speed tiers multiply the rate.** Fast mode bills the same model at double. Totals are bucketed
   per model and speed, and each bucket is priced with its multiplier.
6. **Long requests bill their tier.** Where an entry publishes rates above 200k input tokens (some
   Bedrock models), a request over 200k is billed at them.

| Reading | Meaning |
|---------|---------|
| `≈$4.18` | Self-priced from the rate table |
| `≈$4.18?` | Self-priced, but part of the session couldn't be priced exactly. It reads **low** when a model resolved to no entry, and **high** when only a cache rate was missing and those tokens fell back to the input rate |
| `$4.18` | No `≈`: Claude Code's own figure (rate table absent, or `price_map` off) |

To see which entry a model resolves to:

```bash
.claude/scripts/status-line.py --price-check nebius/zai-org/GLM-5.2
.claude/scripts/status-line.py --refresh-prices      # force a refresh now
```

If a model resolves to the wrong entry, or to none, pin it with the `price_aliases` option:
`nebius/zai-org/GLM-5.2=zai/glm-5.2`.

Rates are list prices, so the figure is an estimate, not an invoice. It ignores negotiated
discounts, subscription plans (where marginal cost is $0), and batch or priority tiers.

## Options

Set them in **`/config`**, where each option is a row (Claude Code 2.1.269+; the pickers need
2.1.271+). Claude Code stores your answers under `pluginConfigs` in your user settings. The status
line reads them on every render, so a change shows on the next update, and upgrades never touch them.

| Option | Default | What it does |
|--------|---------|--------------|
| `glyphs` | `sleek` | Icon theme: `sleek` (monochrome, no special font), `emoji`, `nerd` (needs a Nerd Font), `text` (no icons) |
| `layout` | `auto` | `auto`: two lines at 100+ columns, one below. Or `two-line`, `one-line` |
| `cost`, `rate_limits`, `git`, `cache`, `duration`, `lines`, `badges`, `pr`, `acf_status` | on | Show or hide each segment |
| `subagent_rows` | on | Render the agent panel's rows (see below) |
| `spark_width` | 8 | Prompts in the context trend |
| `ctx_warn`, `ctx_crit` | 70, 90 | Context color thresholds, in % of the compact point |
| `cost_warn`, `cost_crit` | 5, 20 | Cost color thresholds, in $ |
| `compact_at` | `auto` | The window you launch with `--autocompact` (for example `500k`), which the status line can't see |
| `price_map` | on | Off: show Claude Code's own cost figure and never fetch the rate table |
| `price_aliases` | empty | `model=key, model2=key2`: pin model ids to rate-table keys |
| `replace_user_statusline` | off | Install even where your user or managed settings already set a status line |

Options are per user, not per repository: Claude Code reads `pluginConfigs` from user and managed
settings only. An option your organization sets in managed settings wins over yours, so its
`price_map` off keeps the HUD off the network. A repository that needs something different can keep its own copy of the script:
edit its `CONFIG` block and raise its `# mission-control-version:` marker above the plugin's, so
upgrades leave it alone.

To see every theme and both layouts without changing anything:

```bash
COLUMNS=100 .claude/scripts/status-line.py --preview
```

## Installation

```bash
/plugin install acf-mission-control@acf-tools
# Restart Claude Code; the status line sets itself up on the next session start.
```

On session start the plugin:
- copies `status-line.py` into the repository at `.claude/scripts/`;
- configures it in **`.claude/settings.local.json`**, your personal settings, which are never committed;
- adds both files to `.git/info/exclude` unless git already ignores or tracks them.

Nothing your team shares changes, and the script keeps working after you uninstall the plugin.

It changes only what it wrote. A status line counts as Mission Control's only if its command is
exactly `.claude/scripts/status-line.py` (or that plus `--subagents`). A script at that path without
Mission Control's version marker is never replaced, and nothing is installed over it. A settings
file that isn't valid JSON is left as it is. It also leaves your own choices alone:

- **Your own status line** in user or managed settings: Mission Control does not install, says so
  once per repository, and installs only if you turn on `replace_user_statusline`.
- **A team status line** committed in `.claude/settings.json`: never replaced.
- **An install from before 1.4.0**, which wrote to `.claude/settings.json`, moves to
  `.claude/settings.local.json` once. The session-start message says so, and commit the change to
  `settings.json` so teammates stop getting your status line.

**Requirements**: Claude Code 2.1.271 or later (older clients cannot load a plugin whose options
have pickers). Python 3.6+ (standard library only). `git` is optional (branch display). A
terminal with ANSI color; OSC 8 links need iTerm2, kitty, WezTerm or similar. The default `sleek`
theme and the `text` theme use only standard Unicode and need no special font.

## Subagent rows

While `subagent_rows` is on, the plugin also sets `subagentStatusLine`, so each row of the agent
panel reads:

```
● whippet sonnet · ▂▅ 84k/1M · 3m · feature-014-token-refresh
✓ quality-reviewer opus · ▅ 61k/200k · 10m · review feature-012
```

From left to right: status, agent type, model, a trend of the agent's context against its window,
elapsed time, and its description cut to fit. There is no dollar figure: a row's token count isn't
split into input, output and cache, so a price could be off by up to ten times. Your own
`subagentStatusLine` in any settings file is left alone.

## acf-whip run status

When acf-whip runs in the repository, line 1 shows `⟳ auto r2/3` while an autopilot run is on
(`‖ auto r2/3 paused` when it waits for you), and `▶ /go it4` while a `/go` run has written its
heartbeat in the last 30 minutes. It reads two small files and runs no git. Without acf-whip the
segment never appears. A `/go` started with a custom `runLockPath` is not seen.

## Self-upgrading

On every session start the setup hook compares the `# mission-control-version:` marker in the
shipped plugin with the one in your `.claude/scripts/status-line.py` (semantic-version compare):

- **Plugin newer** → your copy is replaced. If you had edited its `CONFIG` block, the session-start
  message lists each edit and the `/config` option to set instead. `price_map: False` is carried
  into the new copy. No `.bak` is written; builds before 1.4.0 wrote one, and you can delete it.
- **Same version** → nothing happens.
- **Local newer** → left alone (never downgraded). **To pin** your own version, raise the marker in
  your copy above the plugin's.

## Uninstallation

```bash
/plugin uninstall acf-mission-control
# The status line keeps working (local copy). To remove it:
rm .claude/scripts/status-line.py
# then delete "statusLine" and "subagentStatusLine" from .claude/settings.local.json
```

## Troubleshooting

| Symptom | Fix |
|---------|-----|
| No status line | Check the session-start message: it did not install over your own status line (turn on `replace_user_statusline`). Otherwise `chmod +x .claude/scripts/status-line.py`, confirm `statusLine` in `.claude/settings.local.json`, and run `claude --debug` for the exit code and stderr. A folder you haven't trusted shows no status line |
| Color codes shown literally | The terminal lacks ANSI support. Use iTerm2 / Windows Terminal / kitty, or set `NO_COLOR=1` |
| The compact point is wrong | You launched with `--autocompact`, which the status line can't see: set `compact_at` to the same value |
| The context reads lower than `/context` | Expected: the status line has the counts from the last response, and `/context` adds what came after |
| `#1234` is not clickable | The terminal doesn't support OSC 8 links (Terminal.app doesn't), or SSH/tmux strips them. `FORCE_HYPERLINK=1 claude` overrides detection |
| Segments disappear | The terminal is too narrow, and the least important ones made room. Widen it, or turn off segments you don't need |
| Cache shows `● warm` with no countdown | Your Claude Code is older than 2.1.251, so the HUD estimates from the time since the last turn |
| Rate limits missing | Only present for Pro/Max subscribers after the first response, or behind a gateway with a spend limit |
| Cost shows `$0.00` (no `≈`) | The rate table isn't cached yet, or `price_map` is off. Run `--refresh-prices` and check network access to raw.githubusercontent.com |
| Cost shows a trailing `?` | Part of the session couldn't be priced exactly. Find the model with `--price-check <model-id>`, then pin it in `price_aliases` |
| An old `status-line.py.bak` | Left by a build before 1.4.0. Delete it |

Test it directly with mock input:

```bash
echo '{"model":{"display_name":"Opus"},"workspace":{"current_dir":"/tmp/proj"},"context_window":{"used_percentage":25,"context_window_size":200000},"session_id":"test"}' | .claude/scripts/status-line.py
```

## Performance

One `git status` per 5 seconds per session, with optional locks off, so it never takes `index.lock` from
a real writer. Pricing reads a distilled rate table and parses **only the transcript bytes appended
since the last render**. Its state lives in `~/.cache/acf-mission-control/state/` (private to you,
pruned after a week) and is rewritten only when something moved. On a 15 MB transcript with 30
subagent transcripts, a render takes ~40 ms warm and ~130 ms on the first scan. Network fetches
always run in a detached process. Claude Code runs the status line after each assistant message
(debounced 300 ms) and every 30 seconds while idle, to keep the countdowns current.

## Tests

```bash
uv run --no-project python -m unittest discover -s acf-mission-control/tests
```

## Support

- Issues: [GitHub Issues](https://github.com/fib7/acf-tools/issues)
- Email: acf@fib7.ai

## License

Copyright 2025-2026 Fibonacci Seven, LLC. Licensed under the Apache License, Version 2.0; see [LICENSE](LICENSE). The Apache-2.0 license applies to all versions of this work, including those distributed before 2026-10-28, and replaces the proprietary terms in those versions' `LICENSE` files.
