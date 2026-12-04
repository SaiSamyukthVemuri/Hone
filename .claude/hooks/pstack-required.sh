#!/usr/bin/env bash
# pstack is Hone's required workflow for ALL work (docs/engineering/pstack.md; operator rule, 3 Dec 2026).
# A sentence in CLAUDE.md alone was skipped for days in one long session, so this hook restates the rule as context:
#   UserPromptSubmit  every prompt
#   SessionStart      startup, resume, clear and compact (a compaction drops what was read before it)
# Usage: pstack-required.sh <HookEventName>. Prints one JSON object; never fails the prompt.
set -u
PSTACK_VERSION="0.15.46" # must equal the version pinned in docs/engineering/pstack.md (tests/docs/pstack-hook.test.ts)
EVENT="${1:-UserPromptSubmit}"
case "$EVENT" in UserPromptSubmit|SessionStart) ;; *) EVENT="UserPromptSubmit" ;; esac
P="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/plugins/cache/cursor-plugins/pstack/${PSTACK_VERSION}"
if [ -f "$P/skills/poteto-mode/SKILL.md" ] && [ -f "$P/docs/harness/claude-code.md" ]; then
  MSG="Hone rule: use pstack ${PSTACK_VERSION} for ALL work. Before acting: (1) unless you have already read them in this session and since the last compaction, read ${P}/skills/poteto-mode/SKILL.md and ${P}/docs/harness/claude-code.md in full; (2) pick the matching playbook in ${P}/skills/poteto-mode/playbooks/ (or the figure-it-out skill) and read it; (3) name that playbook in your reply. Apply docs/engineering/pstack.md: Hone's rules, ENGINEERING_STANDARDS.md and the operator's instructions win any conflict. Start every subagent brief with: Read ${P}/skills/poteto-mode/worker.md before anything else."
else
  MSG="Hone rule: pstack ${PSTACK_VERSION} is required for ALL work, but it is not installed for this user (expected ${P}). Tell the user now and point them to the Claude Code setup in docs/engineering/pstack.md. Do not claim pstack was loaded; continue under Hone's existing standards only until it is installed."
fi
esc() { printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'; }
printf '{"hookSpecificOutput":{"hookEventName":"%s","additionalContext":"%s"}}\n' "$EVENT" "$(esc "$MSG")"
