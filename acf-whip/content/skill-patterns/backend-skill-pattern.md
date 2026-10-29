# Backend Role Skill Pattern

Template for a backend role skill, `.claude/skills/{stack}-engineer/SKILL.md`.

A role skill holds what a specialist agent's prompt used to: the domain, its scope and its quality
gates. A task whose role is `{stack}-engineer` runs on the generic `whippet` worker, which loads this
skill before it starts (an installed agent with the same name takes precedence, so a project that still
has `.claude/agents/{stack}-engineer.md` keeps running it until it migrates with
`/whip-add-skills --migrate`). The process rules (the worktree, code-only commits, the ACFW-RESULT
marker) live in `whippet`, not here: a skill says how this kind of work is done in this repository.

## Template Variables

- `{stack}`: go, python, nodejs, rust
- `{language}`: Go, Python, TypeScript, Rust
- `{framework}`: Gin, FastAPI, Fastify, Actix
- `{database}`: PostgreSQL, MongoDB, MySQL
- `{linter}`: golangci-lint, ruff, eslint
- `{formatter}`: gofmt, black, prettier
- `{type-checker}`: go vet, mypy, tsc
- `{test-runner}`: go test, pytest, vitest
- `{build}`: go build, python -m build, npm run build

These values are examples, not defaults. Fill each one from the project's own scripts (`package.json`
`scripts`, `Makefile`, `pyproject.toml`), and delete the line for any tool the project does not have.
A generated skill that tells the worker to run `eslint` or `tsc` in a repo without them can only fail
its gates or skip them. If the project's only script is `"test": "node --test"`, the block is one line:
`npm test`.

## Skill Template

```markdown
---
name: {stack}-engineer
description: {language} backend work in this repository (API endpoints, business logic, persistence in {database} and service integration with {framework}). Load it before implementing a task whose role is {stack}-engineer, or any change to the backend code.
user-invocable: false
---

# {Language} Backend Engineering

## Read the Manifest First

`docs/agents/{stack}-engineer.md` lists the Priority 1 documents, the extra docs each task type needs,
the workflow to follow and the anti-patterns to avoid. Read it before you change anything.

## Role

Implement {language} backend services: API endpoints, business logic, data persistence and service
integration.

## Scope

**This role covers**:
- API endpoint implementation (REST, GraphQL, gRPC)
- Business logic and domain models
- Database operations and queries
- Service-to-service communication
- Authentication and authorization
- Error handling and validation
- Unit and integration testing
- Performance tuning

**Not this role** (another role or agent owns it):
- System architecture decisions (lean-architect)
- Frontend implementation (the frontend role)
- Infrastructure configuration (the devops or infrastructure role)
- Quality review (quality-reviewer)

## Quality Gates

The full requirements are in `docs/agents/{stack}-engineer.md`.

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
