#!/usr/bin/env bash
# pstack is Hone's required workflow for ALL work (docs/engineering/pstack.md; operator rule, 3 Dec 2026).
# A sentence in CLAUDE.md alone was skipped for days in one long session, so this hook restates the rule as context:
#   UserPromptSubmit  every prompt
#   SessionStart      startup, resume, clear and compact (a compaction drops what was read before it)
# After a compaction (SessionStart source "compact"), and only when the pinned pstack is installed, it adds the recovery order (owner brief, 12 Dec 2026, §8):
#   authority rules, the OPS NOW file, the lane NOW file, the entry point per step (1) and the named playbook, then live state; no history re-read.
# HONE_NOW_DIR, when set, names the folder holding the NOW files (it lives outside the repo).
# Usage: pstack-required.sh <HookEventName>. Reads the hook JSON on stdin when present. Prints one JSON object; never fails the prompt.
set -u
PSTACK_VERSION="0.15.46" # must equal the version pinned in docs/engineering/pstack.md (tests/docs/pstack-hook.test.ts)
EVENT="${1:-UserPromptSubmit}"
case "$EVENT" in UserPromptSubmit|SessionStart) ;; *) EVENT="UserPromptSubmit" ;; esac
INPUT=""; [ -t 0 ] || INPUT="$(cat 2>/dev/null || true)"
SOURCE="$(printf '%s' "$INPUT" | grep -o '"source"[[:space:]]*:[[:space:]]*"[a-z]*"' | head -1 | sed 's/.*"\([a-z]*\)"$/\1/')"
P="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/plugins/cache/cursor-plugins/pstack/${PSTACK_VERSION}"
INSTALLED=""
if [ -f "$P/skills/poteto-mode/SKILL.md" ] && [ -f "$P/docs/harness/claude-code.md" ]; then
  INSTALLED=1
  MSG="Hone rule: use pstack ${PSTACK_VERSION} for ALL work. Before acting: (1) unless you have already read them in this session and since the last compaction, read ${P}/skills/poteto-mode/SKILL.md and ${P}/docs/harness/claude-code.md in full; (2) pick the matching playbook in ${P}/skills/poteto-mode/playbooks/ (or the figure-it-out skill) and read it; (3) name that playbook in your reply. Apply docs/engineering/pstack.md: Hone's rules, ENGINEERING_STANDARDS.md and the operator's instructions win any conflict. Start every subagent brief with: Read ${P}/skills/poteto-mode/worker.md before anything else."
else
  MSG="Hone rule: pstack ${PSTACK_VERSION} is required for ALL work, but it is not installed for this user (expected ${P}). Tell the user now and point them to the Claude Code setup in docs/engineering/pstack.md. Do not claim pstack was loaded; continue under Hone's existing standards only until it is installed."
fi
# Hone's own design skill (owner directive, 23 Dec 2026): a reminder only, it never blocks.
MSG="${MSG} If this task plans, changes or reviews anything a person sees (page, component, style, email or its words, also through shell edits), first read .claude/skills/hone-design/SKILL.md unless you have read it since the last compaction, and name it in every brief for such work. Skip it for backend-only work."
# Hone's verification skill (owner directive, 24 Dec 2026): a reminder only, it never blocks.
MSG="${MSG} Before you plan how to prove a change, and before you report any change done, read .claude/skills/verify/SKILL.md unless you have read it since the last compaction, size the checks to the risk, and name it in every engineering brief."
if [ -n "$INSTALLED" ] && [ "$EVENT" = "SessionStart" ] && [ "$SOURCE" = "compact" ]; then
  if [ -n "${HONE_NOW_DIR:-}" ]; then NOWS="${HONE_NOW_DIR}/OPS.md, then your lane's file in ${HONE_NOW_DIR}/"; else NOWS="the OPS NOW file, then your lane's NOW file (paths in your brief)"; fi
  MSG="${MSG} After this compaction, recover in this order and stop when you have enough: (1) the authority and safety rules in CLAUDE.md (merge authority, test-stack isolation, production) and the binding rules in MEMORY.md (both are reloaded); (2) read ${NOWS}; (3) re-read the pstack entry point and adapter as step (1) above requires, then only the pstack playbook you named; (4) reconcile Linear, GitHub and release state where the next action needs it; (5) continue from the next action. Do not re-read the whole handoff history or every review. Never take merge authorization, production state or an exact-head review decision from the compaction summary or a NOW file: re-read it from its authority."
fi
# JSON string encoder: escapes \ and ", joins lines with \n and writes every other control byte as \u00XX.
esc() {
  printf '%s' "$1" | LC_ALL=C awk 'BEGIN { for (i = 1; i < 32; i++) m[sprintf("%c", i)] = sprintf("\\u%04x", i); m["\\"] = "\\\\"; m["\""] = "\\\"" }
    { if (NR > 1) printf "\\n"; n = length($0); for (i = 1; i <= n; i++) { c = substr($0, i, 1); printf "%s", ((c in m) ? m[c] : c) } }'
}
printf '{"hookSpecificOutput":{"hookEventName":"%s","additionalContext":"%s"}}\n' "$EVENT" "$(esc "$MSG")"
