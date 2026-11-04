# ACF Nitro Mode

Nitro makes Claude put independent tool calls in one message and keep subagents for work that earns
them. It points out work that ran one step at a time when it could have run in parallel, and agents
spawned where a few tool calls would do. Each callout estimates the time lost and shows the faster
version.

**ACF (Agentic Continuous Flow)** is software development where humans govern intelligent agent swarms rather than write code directly. Nitro is the ACF cognitive mode for parallel execution.

## How it works

A SessionStart hook injects `content/parallel-enforcement.md` into Claude's context at the start of
every session. Claude Code runs every tool call in one message in parallel, so the instructions tell
Claude to watch for:

1. **Independent tool calls across messages**: reads, searches, Bash checks, web fetches or edits to
   different files that don't need each other's results, sent one message at a time.
2. **Agents spawned one at a time**: independent `Agent` subagents launched in separate messages
   when they could all start from one.
3. **Subagents that don't earn their cost**: an agent spawned for a lookup the main loop could do in
   a few tool calls, or work split by specialty or role (backend, frontend, data) instead of into
   independent pieces.

A subagent starts with a fresh context window that holds only its prompt, and it hands back only a
summary. Nitro treats it as worth that cost when the work is independent and either needs a fresh
context or would flood the main one: a separate research path, a component behind a clean
interface, black-box verification of finished work. Each agent gets a goal and returns a compact
result.

Every callout has the same shape: the pattern it saw, the waste as a percentage and in seconds or
minutes, the faster version, and a line of encouragement. The persona is an excitable racing coach,
so its output is full of racing metaphors, capital letters and emoji. It is written to encourage,
not to scold.

The numbers are estimates built from assumed round-trip and agent times. Nitro doesn't time
anything.

Earlier versions also pushed Claude to batch `TodoWrite` calls and gave `Task` spawning examples.
Current Claude Code models do not have `TodoWrite` by default, and the subagent tool is now called
`Agent`, so both are gone.

## What it catches

### Independent calls in separate messages

Three calls that don't depend on each other, sent in three messages, cost two extra round-trips:

```
Session: [Reads a file, greps for a symbol, runs git status: three messages]

Nitro: "🏎️ SEQUENTIAL TOOL CALLS DETECTED! None of these needed the others.
       2 extra round-trips = ~4-6 seconds wasted.

       ⏱️ WASTE: 67% slower than one message

       💨 Every independent call goes in ONE message!"
```

### Agents spawned one at a time

Two independent agents that take 3 minutes each finish in 6 minutes one after another, and in 3
minutes when they start together:

```
Session: [Spawns 2 independent research agents across 2 messages]

Nitro: "🏎️ SEQUENTIAL AGENT SPAWNING!

       ⏱️ IMPACT:
       - Sequential: 2 agents × 3 min = 6 minutes
       - Parallel: max(3, 3) = 3 minutes
       - 3 MINUTES LOST (50% waste)

       💨 One message, every independent agent = turbo speed!"
```

### A subagent for a lookup

An agent starts cold, re-reads what the main loop already knows, and sends back a summary. For a
question one search answers, that is pure overhead:

```
Session: [Spawns an agent to find where parseConfig is defined]

Nitro: "🏎️ TOW TRUCK FOR A TIRE CHECK!

       ⏱️ WASTE: ~45 seconds of agent for a ~2-second Grep (~95%)

       💨 If it's a few tool calls, drive it yourself!"
```

### Work split by job title

Backend, frontend and data agents building one login feature share one contract: the API shape and
the schema. Each guesses at the others' halves, and the main loop pays for the integration anyway:

```
Session: [Spawns backend-engineer, frontend-engineer and data-engineer agents for one feature]

Nitro: "🏎️ THREE DRIVERS, ONE CAR!

       ⏱️ IMPACT: 3 cold starts + a rework lap when the guesses disagree.
       Often SLOWER than one loop doing it in order.

       💨 Settle the contract first, then split by independent unit, or just build it."
```

## The arithmetic

The worked examples below use round figures: 2-3 seconds per round-trip and 30-60 seconds for an
agent to start, explore and report. Nitro's callouts pick their own rough numbers, so the two don't
always match.

### Tool calls

```
❌ Sequential (5 reads, 5 messages):
   - 5 round-trips × 2 seconds = 10 seconds

✅ Parallel (5 reads, 1 message):
   - 1 round-trip = 2 seconds

💨 SAVINGS: 8 seconds (80% faster)
```

### Agent spawning

```
❌ Sequential (3 independent agents):
   - Agent 1: 2 minutes
   - Agent 2: 2 minutes (waits for 1)
   - Agent 3: 2 minutes (waits for 2)
   - Total: 6 minutes

✅ Parallel (3 agents, 1 message):
   - Total: max(2, 2, 2) = 2 minutes

💨 SAVINGS: 4 minutes (67% faster)
```

### A lookup agent

```
❌ Agent: ~45 seconds, plus its tokens
✅ Grep: ~2 seconds

💨 SAVINGS: ~43 seconds (~95% faster)
```

## Example session

```
Session: [Reads 4 independent files in 4 messages, then spawns an agent to find
          where one of them is imported]

Nitro: "🏎️ SEQUENTIAL READS + LOOKUP AGENT!

Four independent files, four round-trips. Then a whole agent to answer
one Grep's question!

⏱️ PERFORMANCE IMPACT:
- Reads: 3 extra round-trips → ~8 seconds
- Agent: ~45 seconds for a ~2-second search
- ~50 seconds lost, ~95% waste

💨 NITRO PATTERN:
Message 1:
  Read { file_path: 'a.ts' }  ...  Read { file_path: 'd.ts' }
  Grep { pattern: 'import.*/a' }

One message. Every independent call. Maximum speed. Let's gooooo! 🏁"

Session: [Next lookup: four reads and a Grep in one message]

Nitro: "🏆 NOW THAT'S RACING! One message, no agent = turbo performance!
You just saved ~50 seconds. Keep that parallel execution mindset!"
```

## Installation

```bash
/plugin install acf-nitro@acf-tools
```

## Usage

```bash
# Enable for performance-critical work
/plugin enable acf-nitro

# Disable when enforcement not needed
/plugin disable acf-nitro
```

## With a team, or before an optimization pass

Nitro flags each sequential pattern as it happens. Left on for a team, that feedback is meant to
make batching the default habit:

```
Developer: [Uses sequential patterns]
Nitro: [Provides real-time performance metrics]
Developer: [Learns to think in parallel patterns]

Result: Team naturally writes parallel-first code
```

Before optimization work, turn it on to find where sequential execution happens, then compare
timings before and after:

```
# Enable Nitro before optimization sprint
/plugin enable acf-nitro

# Work through implementation
# Nitro flags all parallelization opportunities

# Measure improvement
# Compare sequential vs parallel execution times
```

## Workflow patterns

The same on/off pattern fits three kinds of work.

### Day-to-day development

```bash
# Start session with Nitro active
/plugin enable acf-nitro

# Develop with real-time performance feedback
# Nitro flags parallelization opportunities as you work

# Build muscle memory for parallel patterns
# Gradually internalize the optimizations

# Optional: Disable for non-critical work
/plugin disable acf-nitro
```

### Performance sprint

```bash
# Before optimization sprint
/plugin enable acf-nitro

# Establish baseline (how much sequential execution exists?)
# Work through codebase, noting all violations

# Fix violations systematically
# Measure improvements with Nitro's metrics

# After sprint
# Compare before/after execution times
```

### Large multi-agent runs

```bash
# Enable before large-scale agent work
/plugin enable acf-nitro

# Plan multi-agent execution
# Nitro flags independent agents spawned one at a time,
# and agents split by role or spawned for lookups

# Execute with optimal performance
# Result: fewer agents, all independent ones started together
```

## When not to use it

- **Learning**: the callouts are noise for a beginner.
- **Casual exploration**: the overhead isn't worth it for low-stakes work.
- **Work that is sequential by design**: each step needs the previous step's result.
- **Step-by-step on request**: the user wants to see each step on its own.

## Variable-Aperture Governance

Faster execution means more iterations in the same time. Turn Nitro on where speed pays and off
where it doesn't:

| Execution Context | Use Nitro? | Reasoning |
|-------------------|-----------|-----------|
| **Multi-agent orchestration** | Yes | Starting independent agents together saves the most time (6 minutes down to 2 in the example above), and dropping needless agents saves the rest |
| **High-volume task execution** | Yes | A few seconds saved per batch add up over many tasks |
| **Performance optimization work** | Yes | You want every sequential step flagged |
| **Research/exploration** | Selectively | Use it if speed matters, skip it while learning |
| **Casual development** | No | On small work the callouts cost more attention than they save |

## Dependency awareness

Sequential execution is correct when one operation needs another's result, or when two writers
would touch the same files. Nitro is told not to flag either.

**Valid sequential** (no violation):
```
Message 1: Read config file
[Need contents to determine next action]
Message 2: Based on config, search for what it names
```

**Invalid sequential** (violation):
```
Message 1: Read file1.ts
Message 2: Read file2.ts
Message 3: Read file3.ts
[All files independent, should be one message]
```

Writers get one file set each: never two parallel agents or edits on one file, and parallel agents
that write code each get their own worktree. The instructions also exempt error-handling and
conditional flows, step-by-step work the user asked for, resource limits the user mentions, and
acf-whip tasks that share a `Worktree:` slug, which run one after another on the same branch by
design. Doing work in the main loop instead of a subagent is never a violation. Nitro is a prompt,
not a static check, so it can still misjudge a dependency.

## Contributing

See the [Contributing Guide](../CONTRIBUTING.md) to propose changes to this mode.

## Support

- Issues: [GitHub Issues](https://github.com/fib7/acf-tools/issues)

## License

Copyright 2025-2026 Fibonacci Seven, LLC. Licensed under the Apache License, Version 2.0; see [LICENSE](LICENSE). The Apache-2.0 license applies to all versions of this work, including those distributed before 2026-10-28, and replaces the proprietary terms in those versions' `LICENSE` files.
