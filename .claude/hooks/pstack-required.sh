#!/usr/bin/env bash
# pstack is Hone's required workflow for ALL work (docs/engineering/pstack.md; operator rule, 3 Dec 2026).
# A sentence in CLAUDE.md alone was skipped for days in one long session, so this hook restates the rule as context:
#   UserPromptSubmit  every prompt
#   SessionStart      startup, resume, clear and compact (a compaction drops what was read before it)
# After a compaction (SessionStart source "compact") it adds the recovery order (owner brief, 12 Dec 2026, §8):
#   authority rules, the OPS NOW file, the lane NOW file, the named playbook only, then live state; no history re-read.
# HONE_NOW_DIR, when set, names the folder holding the NOW files (it lives outside the repo).
# Usage: pstack-required.sh <HookEventName>. Reads the hook JSON on stdin when present. Prints one JSON object; never fails the prompt.
set -u
PSTACK_VERSION="0.15.46" # must equal the version pinned in docs/engineering/pstack.md (tests/docs/pstack-hook.test.ts)
EVENT="${1:-UserPromptSubmit}"
case "$EVENT" in UserPromptSubmit|SessionStart) ;; *) EVENT="UserPromptSubmit" ;; esac
INPUT=""; [ -t 0 ] || INPUT="$(cat 2>/dev/null || true)"
SOURCE="$(printf '%s' "$INPUT" | grep -o '"source"[[:space:]]*:[[:space:]]*"[a-z]*"' | head -1 | sed 's/.*"\([a-z]*\)"$/\1/')"
P="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/plugins/cache/cursor-plugins/pstack/${PSTACK_VERSION}"
if [ -f "$P/skills/poteto-mode/SKILL.md" ] && [ -f "$P/docs/harness/claude-code.md" ]; then
  MSG="Hone rule: use pstack ${PSTACK_VERSION} for ALL work. Before acting: (1) once per session, read ${P}/skills/poteto-mode/SKILL.md and ${P}/docs/harness/claude-code.md in full (after a compaction, only if you switch playbooks or cannot recall them); (2) pick the matching playbook in ${P}/skills/poteto-mode/playbooks/ (or the figure-it-out skill) and read it; (3) name that playbook in your reply. Apply docs/engineering/pstack.md: Hone's rules, ENGINEERING_STANDARDS.md and the operator's instructions win any conflict. Start every subagent brief with: Read ${P}/skills/poteto-mode/worker.md before anything else."
else
  MSG="Hone rule: pstack ${PSTACK_VERSION} is required for ALL work, but it is not installed for this user (expected ${P}). Tell the user now and point them to the Claude Code setup in docs/engineering/pstack.md. Do not claim pstack was loaded; continue under Hone's existing standards only until it is installed."
fi
if [ "$EVENT" = "SessionStart" ] && [ "$SOURCE" = "compact" ]; then
  if [ -n "${HONE_NOW_DIR:-}" ]; then NOWS="${HONE_NOW_DIR}/OPS.md, then your lane's file in ${HONE_NOW_DIR}/"; else NOWS="the OPS NOW file, then your lane's NOW file (paths in your brief)"; fi
  MSG="${MSG} After this compaction, recover in this order and stop when you have enough: (1) the authority and safety rules in CLAUDE.md (merge authority, test-stack isolation, production) and the binding rules in MEMORY.md (both are reloaded); (2) read ${NOWS}; (3) re-read only the pstack playbook you named; (4) reconcile Linear, GitHub and release state where the next action needs it; (5) continue from the next action. Do not re-read the whole handoff history, every review or the full plugin docs. Never take merge authorization, production state or an exact-head review decision from the compaction summary or a NOW file: re-read it from its authority."
fi
esc() { printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'; }
printf '{"hookSpecificOutput":{"hookEventName":"%s","additionalContext":"%s"}}\n' "$EVENT" "$(esc "$MSG")"
