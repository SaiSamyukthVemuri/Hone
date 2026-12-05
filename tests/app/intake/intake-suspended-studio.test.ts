import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

// HON-83 (Codex P2 on #1963). A suspended studio's outstanding intake link can no longer be
// loaded, saved or submitted. Conservative default while Sam decides: the client gets the same
// neutral "can't be completed online" copy as booking, the saved answers stay as they are, and
// restoring the studio makes the same link work again.

type Row = Record<string, unknown>;
const INTAKE_ID = "11111111-1111-4111-8111-111111111111";
const CLIENT_ID = "22222222-2222-4222-8222-222222222222";
const STUDIO_ID = "33333333-3333-4333-8333-333333333333";

const db: { client_intake_forms: Row[]; clients: Row[] } = { client_intake_forms: [], clients: [] };
const writes: string[] = [];

function makeBuilder(table: keyof typeof db) {
  const filters: Array<(r: Row) => boolean> = [];
  const builder: Record<string, unknown> = {
    select: () => builder,
    update: () => { writes.push(`update:${table}`); return builder; },
    eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return builder; },
    is: (c: string, v: unknown) => { filters.push((r) => (r[c] ?? null) === v); return builder; },
    in: () => builder,
    order: () => builder,
    maybeSingle: () => Promise.resolve({ data: db[table].filter((r) => filters.every((f) => f(r)))[0] ?? null, error: null }),
    then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) =>
      Promise.resolve({ data: db[table].filter((r) => filters.every((f) => f(r))), error: null }).then(ok, bad),
  };
  return builder;
}

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from: (t: keyof typeof db) => makeBuilder(t),
    rpc: async (fn: string) => { writes.push(`rpc:${fn}`); return { data: [{ outcome: "saved", new_revision: "1" }], error: null }; },
  }),
}));
vi.mock("@/lib/intake/tokens", () => ({
  verifyIntakeToken: (t: string) => (t === "good" ? { ok: true, intake_id: INTAKE_ID } : { ok: false, error: "malformed" }),
}));
vi.mock("@/lib/rate-limit/public", () => ({ limitTokenRoute: async () => ({ allowed: true }), RATE_LIMIT_MESSAGE: "rate limited" }));
vi.mock("@/lib/notifications/practitioner-notifications", () => ({ recordPractitionerNotification: vi.fn() }));

import { saveIntakeStepAction, submitIntakeAction } from "@/app/intake/[token]/actions";
import { clientIntakeUnavailableMessage } from "@/lib/booking/client-self-service-policy";

function seed(suspendedAt: string | null) {
  db.client_intake_forms = [{
    id: INTAKE_ID, studio_id: STUDIO_ID, client_id: CLIENT_ID, status: "in_progress", revision: 0,
    questionnaire_snapshot: null, current_step: 1, responses: { kept: "answer" }, submitted_at: null, deleted_at: null,
    // The actions read the intake's own studio through the row's embed.
    studio: { name: "Willowby Studio", suspended_at: suspendedAt },
  }];
  db.clients = [{ id: CLIENT_ID, studio_id: STUDIO_ID, name: "Dana" }];
  writes.length = 0;
}

describe("intake links of a suspended studio", () => {
  beforeEach(() => seed("2026-12-05T10:00:00Z"));

  it("saving a step is refused with the neutral copy, and nothing is written", async () => {
    const r = await saveIntakeStepAction({ token: "good", expectedRevision: "0", step: 1, responses: {} });
    expect(r).toMatchObject({ ok: false, error: clientIntakeUnavailableMessage("Willowby Studio") });
    expect(writes).toEqual([]);
    expect(db.client_intake_forms[0].responses).toEqual({ kept: "answer" });
  });

  it("submitting is refused with the neutral copy, and nothing is written", async () => {
    const r = await submitIntakeAction({ token: "good", expectedRevision: "0", responses: {} });
    expect(r).toMatchObject({ ok: false, error: clientIntakeUnavailableMessage("Willowby Studio") });
    expect(writes).toEqual([]);
    expect(db.client_intake_forms[0].status).toBe("in_progress");
  });

  it("the copy does not say why", () => {
    expect(clientIntakeUnavailableMessage("Willowby Studio")).not.toMatch(/suspend/i);
    expect(clientIntakeUnavailableMessage("Willowby Studio")).toContain("Willowby Studio");
  });
});

describe("after restore the same link works again", () => {
  beforeEach(() => seed(null));
  it("a save reaches the intake writer", async () => {
    await saveIntakeStepAction({ token: "good", expectedRevision: "0", step: 1, responses: {} });
    expect(writes).toContain("rpc:write_intake_revision");
  });
});

describe("the intake page refuses before reading any answers", () => {
  it("source: the page checks the intake's own studio before the responses read", () => {
    const src = readFileSync("app/intake/[token]/page.tsx", "utf8").replace(/\/\/.*$/gm, "");
    const check = src.indexOf("studioIsSuspended(");
    expect(check).toBeGreaterThan(-1);
    expect(check).toBeLessThan(src.indexOf('.select("responses, revision'));
    expect(src).toMatch(/clientIntakeUnavailableMessage\(/);
  });
});
