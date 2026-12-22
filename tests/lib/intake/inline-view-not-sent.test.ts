import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { ensureIntakeForClient } from "@/lib/intake/queries";
import { getPortalIntakeStatus } from "@/lib/portal/queries";

vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://app.test" }));

// Staff read intake_link_last_sent_at as "last sent" and intake_link_send_count >= 2 as "Resend again".
// Showing the intake inline sends nothing, so it must write neither.
const writes: { method: string; table: string; body: string }[] = [];

function database(intake: Record<string, unknown>) {
  vi.mocked(createAdminClient).mockReturnValue(createClient("http://test.invalid", "fixture", {
    global: {
      fetch: async (request, init) => {
        const req = new Request(request, init);
        const table = new URL(req.url).pathname.split("/").pop() ?? "";
        if (req.method !== "GET") writes.push({ method: req.method, table, body: await req.text() });
        if (table === "studios") return Response.json([{ booking_intake_policy: "before_confirmation" }]);
        if (req.method === "GET") return Response.json([intake]);
        return new Response(null, { status: 204 });
      },
    },
  }));
}

beforeEach(() => {
  vi.stubEnv("INTAKE_SIGNING_SECRET", "x".repeat(40));
  writes.length = 0;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

const draft = { id: "intake-1", status: "in_progress", deleted_at: null, requested_at: null, intake_link_send_count: 1 };

describe("viewing an intake inline does not mark it sent", () => {
  it("the portal shows the outstanding intake without stamping a send", async () => {
    database(draft);
    const status = await getPortalIntakeStatus("studio", "client");
    expect(status.kind).toBe("outstanding");
    expect(writes.filter((w) => w.table === "client_intake_forms")).toEqual([]);
  });

  it("an emailed link is still stamped as sent (the detector sees the write)", async () => {
    database(draft);
    await ensureIntakeForClient({ studioId: "studio", clientId: "client", appOrigin: "https://app.test", emailed: true });
    const stamp = writes.find((w) => w.table === "client_intake_forms" && w.method === "PATCH");
    expect(stamp).toBeDefined();
    expect(JSON.parse(stamp!.body)).toMatchObject({ intake_link_send_count: 2, intake_link_last_sent_at: expect.any(String) });
  });

  it("the first-visit finish page opens the intake through the view-only path", () => {
    const src = readFileSync("app/book/[slug]/visit/finish/page.tsx", "utf8");
    expect(src).toMatch(/\bopenIntakeForInlineView\(/);
    expect(src).not.toMatch(/\bensureIntakeForClient\b/);
  });
});
