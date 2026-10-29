# Infrastructure Role Skill Pattern

Template for an infrastructure role skill, `.claude/skills/infrastructure-engineer/SKILL.md`.

A role skill holds what a specialist agent's prompt used to: the domain, its scope and its quality
gates. A task whose role is `infrastructure-engineer` runs on the generic `whippet` worker, which loads this
skill before it starts (an installed agent with the same name takes precedence, so a project that still
has `.claude/agents/infrastructure-engineer.md` keeps running it until it migrates with
`/whip-add-skills --migrate`). The process rules (the worktree, code-only commits, the ACFW-RESULT
marker) live in `whippet`, not here: a skill says how this kind of work is done in this repository.

## Template Variables

- `{language}`: the language of the services it deploys (Go, Python, TypeScript)
- `{framework}`: the platform it configures (Kubernetes, Docker Compose, Terraform, Helm)
- `{database}`: the data stores it provisions, or "none"
- `{linter}`: hadolint, tflint, kube-linter
- `{formatter}`: terraform fmt, prettier
- `{type-checker}`: terraform validate, kubeconform
- `{test-runner}`: terratest, helm unittest, a smoke script
- `{build}`: docker build, helm template

These values are examples, not defaults. Fill each one from the project's own scripts (`package.json`
`scripts`, `Makefile`, `pyproject.toml`), and delete the line for any tool the project does not have.
A generated skill that tells the worker to run a tool the repo does not have can only fail its gates
or skip them.

## Skill Template

```markdown
---
name: infrastructure-engineer
description: Infrastructure work for {language} services in this repository ({framework} configuration, deployments, monitoring and CI/CD). Load it before implementing a task whose role is infrastructure-engineer, or any change to infrastructure code.
user-invocable: false
---

# {Language} Infrastructure Engineering

## Read the Manifest First

`docs/agents/infrastructure-engineer.md` lists the Priority 1 documents, the extra docs each task type needs,
the workflow to follow and the anti-patterns to avoid. Read it before you change anything.

## Role

Implement infrastructure for {language} services: Kubernetes resources, deployments, monitoring,
CI/CD and service integration.

## Scope

**This role covers**:
- Kubernetes resources
- Deployments
- Monitoring
- CI/CD
- Service integration
- Error handling and validation
- Testing of the infrastructure code

**Not this role** (another role or agent owns it):
- System architecture decisions (lean-architect)
- Frontend implementation (the frontend role)
- Backend implementation (the backend role)
- Quality review (quality-reviewer)

## Quality Gates

The full requirements are in `docs/agents/infrastructure-engineer.md`.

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
