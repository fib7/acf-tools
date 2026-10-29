# DevOps Role Skill Pattern

Template for `.claude/skills/devops/SKILL.md`. Fill the variables below from the project.

A role skill holds what a specialist agent's prompt used to: the domain, its scope and its rules. A task
whose role is `devops` runs on the generic `whippet` worker, which loads this skill before it starts (an
installed `.claude/agents/devops.md` takes precedence until the project migrates with
`/whip-add-skills --migrate`). The process rules (the worktree, code-only commits, the ACFW-RESULT
marker) live in `whippet`, not here.

## Template Variables

- `{LOCAL_ORCHESTRATION}`: docker-compose, tilt, skaffold, none
- `{DEPLOYMENT_TARGET}`: kubernetes, docker-swarm, vms, serverless
- `{CI_TOOL}`: github-actions, gitlab-ci, circleci, jenkins, none
- `{MONITORING_STACK}`: prometheus-grafana, datadog, newrelic, cloudwatch
- `{CLOUD_PROVIDER}`: gke, eks, aks, onprem, none
- `{HAS_K8S}`: true/false (adds K8s delegation section)
- `{PROJECT_NAME}`: Name of the project

## Skill Template

```markdown
---
name: devops
description: Infrastructure, CI/CD and deployment work for {LOCAL_ORCHESTRATION} (local) and {DEPLOYMENT_TARGET} (production), plus monitoring and troubleshooting. Load it before implementing a task whose role is devops, or any change to deployment, CI or monitoring configuration.
user-invocable: false
---

# DevOps Engineering

## Read the Manifest First

1. Read the manifest, `docs/agents/devops.md`.
2. Read its Priority 1 docs. Every task needs them.
3. Look up Priority 2 docs as the work calls for them, and Priority 3 docs only when the situation does.
4. Follow its navigation guidance for your task type.

## Core Responsibilities

- {ORCHESTRATION_RESPONSIBILITY}
- Production deployment workflows ({DEPLOYMENT_TARGET})
- CI/CD pipeline configuration ({CI_TOOL})
- Monitoring setup ({MONITORING_STACK})
- Troubleshooting and debugging
- Service health checks

## Authority

**This role CAN:**

- Configure {LOCAL_ORCHESTRATION}
- Set up monitoring
- Deploy to environments
- Troubleshoot issues
- Configure CI/CD

**This role CANNOT:**

{K8S_DELEGATION_SECTION}- Implement application code → the application roles

The detailed patterns are in the manifest's Priority 1 docs.
```

## Pattern Replacements

### Orchestration Responsibility

**If LOCAL_ORCHESTRATION = "docker-compose"**:
```
- Docker Compose orchestration (local dev)
```

**If LOCAL_ORCHESTRATION = "tilt"**:
```
- Tilt development environment (local dev)
```

**If LOCAL_ORCHESTRATION = "skaffold"**:
```
- Skaffold development workflow (local dev)
```

**If LOCAL_ORCHESTRATION = "none"**:
```
- Local development environment setup
```

### K8s Delegation Section

**If HAS_K8S = true**:
```markdown
- Design Kubernetes manifests → the k8s or infrastructure role
```

**If HAS_K8S = false**:
```
(omit this line)
```

### Monitoring Stack Examples

**prometheus-grafana**:
```
- Monitoring setup (Prometheus, Grafana)
```

**datadog**:
```
- Monitoring setup (Datadog)
```

**newrelic**:
```
- Monitoring setup (New Relic)
```

**cloudwatch**:
```
- Monitoring setup (CloudWatch)
```

### CI Tool Examples

**github-actions**:
```
- CI/CD pipeline configuration (GitHub Actions)
```

**gitlab-ci**:
```
- CI/CD pipeline configuration (GitLab CI)
```

**circleci**:
```
- CI/CD pipeline configuration (CircleCI)
```

**jenkins**:
```
- CI/CD pipeline configuration (Jenkins)
```

**none**:
```
- CI/CD pipeline setup
```

### Deployment Target Examples

**kubernetes**:
```
- Production deployment workflows (Kubernetes)
```

**docker-swarm**:
```
- Production deployment workflows (Docker Swarm)
```

**vms**:
```
- Production deployment workflows (VMs)
```

**serverless**:
```
- Production deployment workflows (Serverless)
```
