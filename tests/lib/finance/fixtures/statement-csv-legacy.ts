import { buildStatementDocument, type DocumentVisitInput, type FeeItemInput } from "@/lib/finance/statement-document";
import type { StatementKind, StatementMoneyLine } from "@/lib/finance/statement";

const L = (kind: StatementKind, cents: number | null, source: StatementMoneyLine["source"] = "settlement"): StatementMoneyLine => ({ kind, cents, source });
const visit = (id: string, day: string, over: Partial<DocumentVisitInput>): DocumentVisitInput => ({
  appointmentId: id, clientId: "client-1", localDate: `2026-11-${day}`, localTime: "10:00", startsAt: `2026-11-${day}T15:00:00Z`,
  serviceName: "Service A", scheduledMinutes: 60, practitionerId: "prac-1", practitionerName: "Practitioner One",
  feeCandidates: [{ source: "settlement_quote", cents: 10000 }], lines: [], ...over,
} as DocumentVisitInput);

export function legacyFixtureDocument() {
  const visits: DocumentVisitInput[] = [
    visit("v1", "02", { lines: [L("collected_card_session", 10000, "card")] }),
    visit("v2", "03", { serviceName: "=HYPERLINK(\"x\"), \"Tricky\"", lines: [L("collected_cash", 10000), L("refunded_partial", 3000)] }),
    visit("v3", "04", { lines: [L("refunded_card_session", 10000, "card")] }),
    visit("v4", "05", { lines: [] }),
    visit("v5", "06", { feeCandidates: [{ source: "settlement_quote", cents: 8000 }], lines: [L("collected_e_transfer", 5000), L("still_owes_note", null)] }),
    visit("v6", "07", { eligibility: "not_completed" } as Partial<DocumentVisitInput>),
  ];
  const feeItems: FeeItemInput[] = [
    { appointmentId: "f1", clientId: "client-1", localDate: "2026-11-08", startsAt: "2026-11-08T15:00:00Z", reason: "no_show_fee", feeCandidates: [{ source: "card_attempt", cents: 2500 }], lines: [L("collected_card_fee", 2500, "card")] } as FeeItemInput,
    { appointmentId: "v6", clientId: "client-1", localDate: "2026-11-07", startsAt: "2026-11-07T15:00:00Z", reason: "uncompleted_booking_payment", feeCandidates: [], lines: [L("collected_cash", 4000), L("refunded_partial", 1500, "card")] } as FeeItemInput,
  ];
  const r = buildStatementDocument({
    studioId: "studio-1",
    identity: { studioName: "Studio, One", legalEntityName: null, address: null, contactEmail: null },
    client: { id: "client-1", name: "Ada Lovelace" },
    scope: { kind: "full_history" },
    currency: "cad",
    preparedOn: "2026-11-30",
    visits,
    feeItems,
  });
  if (!r.ok) throw new Error(r.error);
  return r.document;
}
