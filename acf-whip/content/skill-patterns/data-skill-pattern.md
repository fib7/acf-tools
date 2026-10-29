# Data Role Skill Pattern

Template for a data role skill, `.claude/skills/data-engineer/SKILL.md`.

A role skill holds what a specialist agent's prompt used to: the domain, its scope and its quality
gates. A task whose role is `data-engineer` runs on the generic `whippet` worker, which loads this
skill before it starts (an installed agent with the same name takes precedence, so a project that still
has `.claude/agents/data-engineer.md` keeps running it until it migrates with
`/whip-add-skills --migrate`). The process rules (the worktree, code-only commits, the ACFW-RESULT
marker) live in `whippet`, not here: a skill says how this kind of work is done in this repository.

## Template Variables

- `{language}`: Python, Scala, SQL (the pipelines' language)
- `{framework}`: Dagster, Airflow, dbt, BentoML
- `{database}`: PostgreSQL, BigQuery, Snowflake, DuckDB
- `{linter}`: ruff, sqlfluff
- `{formatter}`: black, sqlfmt
- `{type-checker}`: mypy
- `{test-runner}`: pytest, dbt test
- `{build}`: dagster definitions validate, dbt build

These values are examples, not defaults. Fill each one from the project's own scripts (`package.json`
`scripts`, `Makefile`, `pyproject.toml`), and delete the line for any tool the project does not have.
A generated skill that tells the worker to run a tool the repo does not have can only fail its gates
or skip them.

## Skill Template

```markdown
---
name: data-engineer
description: {language} data work in this repository (pipelines, transformations, ETL workflows and persistence in {database}). Load it before implementing a task whose role is data-engineer, or any change to the data code.
user-invocable: false
---

# {Language} Data Engineering

## Read the Manifest First

`docs/agents/data-engineer.md` lists the Priority 1 documents, the extra docs each task type needs,
the workflow to follow and the anti-patterns to avoid. Read it before you change anything.

## Role

Build {language} data pipelines, transformations and ETL workflows, and integrate them with other
services.

## Scope

**This role covers**:
- Data pipelines
- Transformations and ETL workflows
- Database operations and queries
- Service integration
- Error handling and validation
- Unit and integration testing
- Performance tuning

**Not this role** (another role or agent owns it):
- System architecture decisions (lean-architect)
- Frontend implementation (the frontend role)
- Infrastructure configuration (the devops or infrastructure role)
- Quality review (quality-reviewer)

## Quality Gates

The full requirements are in `docs/agents/data-engineer.md`.

**Zero Bypass Tolerance**: every quality gate must pass. No `--no-verify`, no disabled rules, no
lowered thresholds.

**Stack-Specific Commands**:
```bash
{linter}       # Code linting
{formatter}    # Code formatting
{type-checker} # Type checking
{test-runner}  # Testing with coverage
{build}        # Build verification
```
```
