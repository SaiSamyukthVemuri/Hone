import "server-only";

import { todayInTz } from "@/lib/booking/tz";
import type { Source } from "@/lib/commissions/book";
import { addDays } from "@/lib/commissions/periods";
import { FROM_THE_START, replacedBy, type Agreement } from "@/lib/commissions/rules";
import type { ServiceOption, TeamMember } from "@/lib/commissions/server";
import type { AgreementEditorProps } from "./AgreementEditor";

const EVERYONE = "Everyone without their own rate";

export const historyOf = (source: Source | null, id: string | null): Agreement[] => (source?.agreements ?? []).filter((a) => a.practitioner_id === id).sort((a, b) => b.version - a.version);

export function editorProps({ id, source, team, services, timezone }: { id: string | null; source: Source | null; team: TeamMember[]; services: ServiceOption[]; timezone: string }): AgreementEditorProps {
  const today = todayInTz(timezone);
  const monthStart = `${today.slice(0, 7)}-01`;
  const history = historyOf(source, id);
  const current = history.find((a) => a.effective_from <= today && (a.effective_to === null || a.effective_to >= today) && !replacedBy(history, a)) ?? history[0] ?? null;
  const locked = source?.statements.filter((s) => id === null || s.practitioner_id === id).map((s) => s.period_end).sort().at(-1) ?? null;
  const minFrom = locked ? addDays(locked, 1) : null;
  const tracksFrom = source?.settings.tracks_from ?? monthStart;
  const untouched = history.every((a) => a.effective_from === FROM_THE_START);
  const wanted = untouched ? tracksFrom : monthStart;
  return {
    who: id, personName: team.find((p) => p.id === id)?.name ?? "everyone without their own rate", first: source === null, version: history[0]?.version ?? 0, initialRules: current?.rules ?? null,
    people: [...team.filter((p) => p.active || p.id === id).map((p) => ({ value: p.id, name: p.name })), { value: "studio", name: EVERYONE }],
    defaultFrom: minFrom && minFrom > wanted ? minFrom : wanted, minFrom, countsFrom: source?.settings.tracks_from ?? null,
    services: services.map(({ id: s, name, active }) => ({ id: s, name, active })), currency: source?.currency ?? "cad", names: Object.fromEntries(team.map((p) => [p.id, p.name])),
  };
}
