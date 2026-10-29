# Changelog: acf-nitro

All notable changes to acf-nitro. Format loosely follows Keep a Changelog. Releases before 1.0.5
are recorded only in the git history.

## 1.0.5: one message for independent calls, subagents only where they pay

- **Nitro now enforces what current Claude Code can do.** It used to watch for separate `TodoWrite`
  calls and for `Task` subagents spawned one per message, and its examples split work by specialty
  (backend-engineer, frontend-engineer, data-engineer). Current models do not have `TodoWrite` by
  default, the subagent tool is named `Agent`, and splitting by specialty is the pattern that loses
  context at every handoff. The injected rules (`content/parallel-enforcement.md`) now cover:
  - independent tool calls (reads, searches, Bash checks, fetches, edits to different files) sent
    one message at a time instead of together;
  - independent `Agent` subagents launched in separate messages;
  - subagents that do not earn their cost: one spawned for a lookup a few tool calls would answer,
    or work split by specialty or role instead of into independent pieces.
- A subagent is still the right call for independent work that needs a fresh context or would flood
  the main one, and sequential work is still correct when a step needs another's result or two
  writers would touch the same files.
- The rules file is slightly shorter (10,393 bytes, was 10,484). The persona is unchanged.
