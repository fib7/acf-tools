#!/usr/bin/env bash
# migrate-agents.sh — turn a project's specialist AGENTS into role SKILLS (acf-whip 3.7.0).
#
# /go runs a task whose role is a skill on the generic whippet worker, which loads that skill. An
# installed agent with the same name still wins, so a project keeps running its specialists until this
# script converts them. Each non-universal .claude/agents/<name>.md becomes
# .claude/skills/<name>/SKILL.md (same name, so every task's Assigned Agent keeps resolving), and the
# agent file is deleted. Nothing is committed: both changes are left in the working tree for review.
#
# The conversion is mechanical and keeps the agent's body verbatim. The frontmatter becomes name,
# description and user-invocable: false (model, color and tools belong to an agent, not a skill). A body
# that still carries process steps (Step 0 clean-checkout, the ACFW-RESULT marker) is harmless: the
# dispatch prompt and the whippet agent carry the same rules.
#
# Usage:
#   migrate-agents.sh [--repo DIR] [--dry-run] [name ...]
#     --repo DIR   repository root (default: git rev-parse --show-toplevel)
#     --dry-run    print what would happen, change nothing
#     name ...     migrate exactly these agents (default: the agents named like acf-whip specialists,
#                  `*-engineer` and `devops`; any other agent is reported and left alone, because it
#                  may serve the project outside acf-whip, and converting it deletes the agent file)
#
# Output: one line per agent, then a summary.
#   MIGRATED|<name>|.claude/skills/<name>/SKILL.md
#   SKIPPED|<name>|<reason>
#   MIGRATE|migrated=N|skipped=M
# Exit codes: 0 ok (including nothing to do) · 1 usage · 3 not a repository

set -u

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLUGIN_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
UNIVERSAL_DIR="$PLUGIN_ROOT/content/agent-patterns/universal"

REPO=""; DRY=0; ONLY=()
while [ $# -gt 0 ]; do
  case "$1" in
    --repo)    REPO="${2:-}"; shift 2 ;;
    --dry-run) DRY=1; shift ;;
    -h|--help) sed -n '2,25p' "$0"; exit 0 ;;
    -*)        echo "FATAL: unknown flag '$1'" >&2; exit 1 ;;
    *)         ONLY+=("$1"); shift ;;
  esac
done
[ -n "$REPO" ] || REPO=$(git rev-parse --show-toplevel 2>/dev/null) || { echo "FATAL: not inside a git repository (pass --repo)" >&2; exit 3; }
[ -d "$REPO" ] || { echo "FATAL: --repo '$REPO' is not a directory" >&2; exit 3; }

# whip's own process agents are never roles to migrate. The list is the shipped universal patterns, plus
# workflow-architect, which shipped until 3.7.0 and is now simply unused (delete it, never convert it).
universal=$(ls "$UNIVERSAL_DIR" 2>/dev/null | sed -n 's/-pattern\.md$//p')
is_universal() { printf '%s\n' "$universal" | grep -qxF "$1" || [ "$1" = "workflow-architect" ]; }
wanted() {
  [ ${#ONLY[@]} -eq 0 ] && return 0
  local n; for n in "${ONLY[@]}"; do [ "$n" = "$1" ] && return 0; done; return 1
}
# The names acf-whip's generators gave specialist agents. Without explicit names, only these convert.
specialist_name() { case "$1" in *-engineer|devops) return 0 ;; esac; return 1; }

# The description from YAML frontmatter: a plain one-line value, a quoted one, or a folded/literal block
# (indented continuation lines joined with spaces). Empty when there is none.
frontmatter_description() { # <file>
  awk -v q="'" '
    NR == 1 { if ($0 != "---") exit; infm = 1; next }
    infm && $0 == "---" { exit }
    infm && inblock { if ($0 ~ /^[ \t]+/) { sub(/^[ \t]+/, ""); d = d (d == "" ? "" : " ") $0; next } else inblock = 0 }
    infm && /^description:[ \t]*/ {
      v = $0; sub(/^description:[ \t]*/, "", v)
      if (v ~ /^[|>][-+]?[ \t]*$/) { inblock = 1; d = ""; next }
      if (v ~ /^".*"$/ || v ~ ("^" q ".*" q "$")) v = substr(v, 2, length(v) - 2)
      d = v
    }
    END { print d }
  ' "$1"
}
# The body: everything after the closing frontmatter fence, or the whole file when it has none.
body_of() { # <file>
  awk 'NR == 1 && $0 != "---" { nofm = 1 } nofm { print; next } NR > 1 && !done && $0 == "---" { done = 1; next } done { print }' "$1"
}
yaml_dq() { printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'; }

migrated=0 skipped=0
for f in "$REPO"/.claude/agents/*.md; do
  [ -e "$f" ] || continue
  name=$(basename "$f" .md)
  wanted "$name" || continue
  if is_universal "$name"; then
    [ ${#ONLY[@]} -gt 0 ] && { echo "SKIPPED|$name|a whip process agent, not a role"; skipped=$((skipped + 1)); }
    continue
  fi
  if [ ${#ONLY[@]} -eq 0 ] && ! specialist_name "$name"; then
    echo "SKIPPED|$name|not named like an acf-whip specialist (*-engineer, devops) — name it to convert it"
    skipped=$((skipped + 1)); continue
  fi
  # Converting deletes the agent file. Git is the only undo, so an agent file git does not track (new,
  # or gitignored) is never converted: its deletion could not be taken back.
  if ! git -C "$REPO" ls-files --error-unmatch ".claude/agents/$name.md" >/dev/null 2>&1; then
    echo "SKIPPED|$name|.claude/agents/$name.md is not tracked by git, so deleting it could not be undone — commit it first, then migrate"
    skipped=$((skipped + 1)); continue
  fi
  # A frontmatter that opens and never closes would leave the skill with no body at all.
  if [ "$(head -1 "$f")" = "---" ] && [ "$(awk 'NR > 1 && $0 == "---" { n++ } END { print n + 0 }' "$f")" = 0 ]; then
    echo "SKIPPED|$name|its frontmatter has no closing --- line, so the body cannot be found — fix the file first"
    skipped=$((skipped + 1)); continue
  fi
  dest_dir="$REPO/.claude/skills/$name"; dest="$dest_dir/SKILL.md"
  if [ -e "$dest" ]; then
    echo "SKIPPED|$name|.claude/skills/$name/SKILL.md already exists — merge the agent into it by hand, then delete .claude/agents/$name.md"
    skipped=$((skipped + 1)); continue
  fi
  desc=$(frontmatter_description "$f")
  [ -n "$desc" ] || desc="Conventions and quality gates for $name work in this repository. Load it before working on a task whose role is $name."
  if [ "$DRY" = 1 ]; then echo "MIGRATED|$name|.claude/skills/$name/SKILL.md (dry run: nothing written)"; migrated=$((migrated + 1)); continue; fi
  mkdir -p "$dest_dir" || { echo "SKIPPED|$name|cannot create .claude/skills/$name/"; skipped=$((skipped + 1)); continue; }
  {
    printf -- '---\nname: %s\ndescription: "%s"\nuser-invocable: false\n---\n' "$name" "$(yaml_dq "$desc")"
    printf '<!-- Migrated from .claude/agents/%s.md by /whip-add-skills --migrate (acf-whip 3.7.0). The\n     whippet worker loads this skill; the process rules (worktree, commits, ACFW-RESULT) live there. -->\n' "$name"
    body_of "$f"
  } > "$dest.tmp" && mv "$dest.tmp" "$dest" || { rm -f "$dest.tmp"; echo "SKIPPED|$name|could not write .claude/skills/$name/SKILL.md"; skipped=$((skipped + 1)); continue; }
  rm -f "$f"
  echo "MIGRATED|$name|.claude/skills/$name/SKILL.md"
  migrated=$((migrated + 1))
done
echo "MIGRATE|migrated=$migrated|skipped=$skipped"
