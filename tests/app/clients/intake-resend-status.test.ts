import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  computeIntakeLinkStatus,
  INTAKE_LINK_CLOSE_TO_EXPIRY_DAYS,
} from "@/lib/intake/link-status";
const root = path.resolve(__dirname, "../../../");
const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");
const codeOnly = (src: string) =>
  src
    .split("\n")
    .filter((l) => !/^\s*\/\//.test(l) && !/^\s*--/.test(l))
    .join("\n");
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-07-01T12:00:00.000Z");
const base = {
  started_at: "2026-06-01T12:00:00.000Z",
  intake_link_last_sent_at: null as string | null,
  intake_link_expires_at: null as string | null,
  intake_link_send_count: 0 as number | null,
};
describe("migration 0097 adds safe intake-link metadata columns", () => {
  const MIG = read("supabase/migrations/0097_intake_link_metadata.sql");
  it("adds the three columns, nullable / default-safe, non-destructive", () => {
    expect(MIG).toMatch(/add column if not exists intake_link_last_sent_at timestamptz/);
    expect(MIG).toMatch(/add column if not exists intake_link_expires_at timestamptz/);
    expect(MIG).toMatch(/add column if not exists intake_link_send_count integer not null default 0/);
  });
  it("makes no RLS / status-enum / token / destructive change", () => {
    const sql = codeOnly(MIG);
    expect(sql).not.toMatch(/create policy|alter policy|drop policy/i);
    expect(sql).not.toMatch(/status_check|enum/i);
    expect(sql).not.toMatch(/drop column|drop table|token/i);
  });
});
describe("computeIntakeLinkStatus", () => {
  it("healthy: many days left → Resend intake link (count < 2)", () => {
    const s = computeIntakeLinkStatus(
      { ...base, intake_link_expires_at: new Date(NOW + 10 * DAY).toISOString(), intake_link_send_count: 1 },
      NOW,
    );
    expect(s.state).toBe("healthy");
    expect(s.daysLeft).toBe(10);
    expect(s.usingFallback).toBe(false);
    expect(s.buttonLabel).toBe("Resend intake link");
  });
  it("healthy but resent (send_count >= 2) → Resend again", () => {
    const s = computeIntakeLinkStatus(
      { ...base, intake_link_expires_at: new Date(NOW + 8 * DAY).toISOString(), intake_link_send_count: 3 },
      NOW,
    );
    expect(s.state).toBe("healthy");
    expect(s.buttonLabel).toBe("Resend again");
  });
  it("close to expiry (<= threshold days) → Send fresh link", () => {
    const s = computeIntakeLinkStatus(
      { ...base, intake_link_expires_at: new Date(NOW + INTAKE_LINK_CLOSE_TO_EXPIRY_DAYS * DAY).toISOString() },
      NOW,
    );
    expect(s.state).toBe("closeToExpiry");
    expect(s.buttonLabel).toBe("Send fresh link");
  });
  it("expired → Send fresh link, negative daysLeft", () => {
    const s = computeIntakeLinkStatus(
      { ...base, intake_link_expires_at: new Date(NOW - 2 * DAY).toISOString() },
      NOW,
    );
    expect(s.state).toBe("expired");
    expect(s.daysLeft).toBeLessThan(0);
    expect(s.buttonLabel).toBe("Send fresh link");
  });
  it("legacy null metadata → usingFallback from started_at + TTL", () => {
    const s = computeIntakeLinkStatus(base, NOW);
    expect(s.usingFallback).toBe(true);
    expect(s.state).toBe("expired");
    expect(s.lastSentAt).toBeNull();
    expect(s.sendCount).toBe(0);
  });
});
describe("stamping helper + every mint path stamps metadata", () => {
  const QUERIES = read("lib/intake/queries.ts");
  const ACTIONS = read("app/(app)/clients/[id]/intake/actions.ts");
  it("stampIntakeLinkIssued refreshes expiry + increments count; sets last_sent_at only when emailed", () => {
    expect(QUERIES).toMatch(/export async function stampIntakeLinkIssued/);
    expect(QUERIES).toMatch(/intake_link_expires_at: expiresAt/);
    expect(QUERIES).toMatch(/intake_link_send_count: nextCount/);
    expect(QUERIES).toMatch(/if \(opts\.emailed\)/);
    expect(QUERIES).toMatch(/patch\.intake_link_last_sent_at/);
    expect(QUERIES).not.toMatch(/stampIntakeLinkIssued[\s\S]{0,600}responses/);
  });
  it("booking/reschedule (ensureIntakeForClient) stamps every link it issues; the inline view stamps none", () => {
    const body = (name: string) => {
      const start = QUERIES.search(new RegExp(`(?:export )?async function ${name}\\(`));
      expect(start).toBeGreaterThanOrEqual(0);
      const next = QUERIES.slice(start + 1).search(/\n(?:export )?async function /);
      return codeOnly(next < 0 ? QUERIES.slice(start) : QUERIES.slice(start, start + 1 + next));
    };
    expect(body("ensureIntakeForClient")).toMatch(
      /const issued = await openIntakeLink\(admin, params\);\s*if \(issued\) await stampIntakeLinkIssued\(admin, issued\.id, \{ emailed: params\.emailed \?\? true \}\);\s*return issued;/,
    );
    expect(body("openIntakeForInlineView")).not.toMatch(/stampIntakeLinkIssued|intake_link_/);
    expect(body("openIntakeLink")).not.toMatch(/stampIntakeLinkIssued|intake_link_/);
  });
  it("confirmed resends settle the durable send count and copying only stamps the link", () => {
    expect(ACTIONS).toContain('admin.rpc("settle_intake_resend", { ...scope, p_payload_digest: digest })');
    expect(ACTIONS).toContain("settled.error || settled.data !== true");
    expect(ACTIONS).not.toMatch(/stampIntakeLinkIssued\(createAdminClient\(\), intake\.id, \{\s*emailed: true/);
    expect(ACTIONS).toMatch(/stampIntakeLinkIssued\(createAdminClient\(\), intake\.id, \{\s*emailed: false,?\s*\}\)/);
  });
  it("the initial email and the resend share the same settlement path", () => {
    expect(ACTIONS).toContain("deliverIntake(createAdminClient(), requestId, auth, created.intakeId, auth.client.email");
    expect(ACTIONS).toContain("deliverIntake(createAdminClient(), requestId, auth, intake.id, auth.client.email");
    expect(ACTIONS).not.toContain("stampIntakeLinkIssued(createAdminClient(), created.id");
  });
  it("no raw token stored + no token/PII logging in the stamp", () => {
    expect(QUERIES).not.toMatch(/intake_link_token|token:/);
    expect(QUERIES).toMatch(/Failed to stamp intake link metadata/);
    expect(QUERIES).not.toMatch(/console\.[a-z]+\([^)]*token/i);
  });
});
describe("smart status UI on the resend card", () => {
  const CARD = read("app/(app)/clients/[id]/intake/IntakeResendCard.tsx");
  const CARD_CODE = codeOnly(CARD);
  const OVERVIEW = read("app/(app)/clients/[id]/page.tsx");
  const PAGE = read("app/(app)/clients/[id]/intake/page.tsx");
  it("renders normal-state status lines", () => {
    expect(CARD).toMatch(/Intake link emailed/);
    expect(CARD).toMatch(/Current link expires/);
    expect(CARD).toMatch(/"days"\} left/);
    expect(CARD).toMatch(/Client has not submitted yet\./);
  });
  it("renders close-to-expiry and expired copy with Send fresh link", () => {
    expect(CARD).toMatch(/This intake link expires soon\. Send a fresh link so the client can\s*continue\./);
    expect(CARD).toMatch(/This intake link has likely expired\. Send a fresh link\./);
  });
  it("keeps the legacy started_at fallback hedge", () => {
    expect(CARD).toMatch(/The previous link may have expired\./);
    expect(CARD).toMatch(/status\.usingFallback && linkMaybeExpired/);
  });
  it("uses the computed dynamic button label", () => {
    expect(CARD).toMatch(/status\.buttonLabel/);
  });
  it("does not overclaim delivery/receipt/opened/completed", () => {
    expect(CARD_CODE).not.toMatch(/\b(delivered|received|opened by|has opened)\b/i);
  });
  it("both surfaces compute + pass the status", () => {
    expect(PAGE).toMatch(/status=\{computeIntakeLinkStatus\(intake, Date\.now\(\)\)\}/);
    // The profile's Health block moved into HealthTab; it receives page.tsx's request-time Date.now() as nowMs.
    const HEALTH = read("app/(app)/clients/[id]/_profile/tabs/HealthTab.tsx");
    expect(HEALTH).toMatch(/status=\{computeIntakeLinkStatus\(intake, nowMs\)\}/);
    expect(OVERVIEW).toMatch(/const visitNowMs = Date\.now\(\);/);
    expect(OVERVIEW).toMatch(/<HealthTab[\s\S]*?nowMs=\{visitNowMs\}/);
    expect(PAGE).toMatch(/linkMaybeExpired=/);
    expect(HEALTH).toMatch(/linkMaybeExpired=/);
  });
});
const issue = vi.hoisted(() => ({ rows: [] as Array<Record<string, unknown>>, inserts: [] as Array<Record<string, unknown>> }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ from: () => {
  let inserted: Record<string, unknown> | null = null;
  let patch: Record<string, unknown> | null = null;
  let id: unknown;
  const q = {
    select: () => q, eq: (key: string, value: unknown) => { if (key === "id") id = value; return q; },
    is: () => q, order: () => q, limit: () => q, abortSignal: () => q,
    insert: (value: Record<string, unknown>) => { inserted = { id: `issued-${issue.inserts.length}`, revision: 0, ...value }; issue.inserts.push(inserted); issue.rows.push(inserted); return q; },
    update: (value: Record<string, unknown>) => { patch = value; return q; },
    single: async () => ({ data: inserted, error: null }),
    maybeSingle: async () => ({ data: issue.rows.find(r => id === undefined || r.id === id) ?? null, error: null }),
    then: (resolve: (value: unknown) => unknown) => { const row = issue.rows.find(r => r.id === id); if (row && patch) { const priorRevision = Number(row.revision); Object.assign(row, patch); row.revision = priorRevision + 1; } return Promise.resolve(resolve({ data: patch ? null : issue.rows, error: null })); },
  }; return q;
} }) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/intake/tokens", () => ({ generateIntakeToken: () => "synthetic-token" }));
describe("0246 CAS decoder-first issuance remains unverified", () => {
  it("both real creation helpers explicitly issue NULL, never a known catalogue", async () => {
    const { ensureIntakeForClient, createIntakeRequestForClient } = await import("@/lib/intake/queries");
    const { questionnaireForRow } = await import("@/lib/intake/questionnaire");
    issue.rows = []; issue.inserts = [];
    const context = { studioId: "studio-A", clientId: "client-A", appOrigin: "https://example.test" };
    expect(await ensureIntakeForClient(context)).not.toBeNull();
    expect(await createIntakeRequestForClient({ ...context, requestedBy: "derived-practitioner" })).not.toBeNull();
    expect(issue.inserts).toHaveLength(2);
    for (const row of issue.inserts) {
      expect(row).toHaveProperty("questionnaire_snapshot", null);
      expect(questionnaireForRow(row.questionnaire_snapshot).kind).toBe("legacy");
      expect(row.studio_id).toBe(context.studioId);
      expect(row.client_id).toBe(context.clientId);
    }
    expect(issue.inserts[1].requested_by).toBe("derived-practitioner");
    expect(issue.inserts[0].intake_link_send_count).toBe(1);
    expect(issue.inserts[0].revision).toBe(1);
    expect(issue.inserts[1].revision).toBe(0);
  });
  it.each(["legacy", "known"])("reusing a %s in-progress row preserves its snapshot and answers", async (kind) => {
    const { ensureIntakeForClient } = await import("@/lib/intake/queries");
    const { ISSUED_QUESTIONNAIRE, questionnaireForRow } = await import("@/lib/intake/questionnaire");
    const snapshot = kind === "legacy" ? null : structuredClone(ISSUED_QUESTIONNAIRE);
    const row = { id: "existing", status: "in_progress", questionnaire_snapshot: snapshot, responses: { legal_name: "Synthetic" }, revision: 7 };
    const original = structuredClone(row);
    issue.rows = [row]; issue.inserts = [];
    expect(await ensureIntakeForClient({ studioId: "studio-A", clientId: "client-A", appOrigin: "https://example.test" })).not.toBeNull();
    expect(issue.inserts).toHaveLength(0);
    expect(row.questionnaire_snapshot).toEqual(original.questionnaire_snapshot);
    expect(row.responses).toEqual(original.responses);
    expect(row.revision).toBe(8);
    expect(questionnaireForRow(row.questionnaire_snapshot).kind).toBe(kind);
    expect(issue.rows[0].intake_link_send_count).toBe(1);
  });
  it("reissue leaves a known submitted history row intact while issuing NULL", async () => {
    const { createIntakeRequestForClient, ensureIntakeForClient } = await import("@/lib/intake/queries");
    const { ISSUED_QUESTIONNAIRE } = await import("@/lib/intake/questionnaire");
    const history = { id: "history", status: "submitted", questionnaire_snapshot: structuredClone(ISSUED_QUESTIONNAIRE), responses: { legal_name: "Synthetic" }, revision: 9 };
    const before = structuredClone(history);
    issue.rows = [history]; issue.inserts = [];
    const context = { studioId: "studio-A", clientId: "client-A", appOrigin: "https://example.test" };
    expect(await ensureIntakeForClient(context)).toBeNull();
    expect(issue.inserts).toHaveLength(0);
    expect(await createIntakeRequestForClient({ ...context, requestedBy: "derived-practitioner" })).not.toBeNull();
    expect(issue.inserts).toHaveLength(1);
    expect(issue.inserts[0]).toHaveProperty("questionnaire_snapshot", null);
    expect(history).toEqual(before);
  });
});
