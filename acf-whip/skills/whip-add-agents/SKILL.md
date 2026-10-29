---
name: whip-add-agents
description: Replaced by /whip-add-skills in acf-whip 3.7.0. Writes nothing; it only tells you which command to run instead.
---

# /whip-add-agents (replaced by /whip-add-skills)

acf-whip 3.7.0 replaced specialist agents with role skills: a task's role is now a skill in
`.claude/skills/<role>/SKILL.md`, which the `whippet` worker loads, and an installed agent of the same
name keeps running its tasks until you convert it. This command was renamed `/whip-add-skills` to
match, and it no longer generates anything.

Reply with the two sentences above and the next step below, then stop. Do not detect the stack, and
do not write, edit or delete any file.

- `/whip-add-skills` writes the role skills the stack needs, with their manifests and quality-gate
  docs. It takes the same flags (`--backend=`, `--frontend=`, `--data=`, `--infrastructure=`).
- `/whip-add-skills --migrate` converts the specialist agents already in `.claude/agents/` into role
  skills (`--dry-run` lists what it would convert).

This stub ships for one release and will then be removed.
