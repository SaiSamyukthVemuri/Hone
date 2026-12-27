import { createClient } from "@supabase/supabase-js";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import OverInvitePage from "@/app/(app)/settings/waitlist/over-invite/page";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
const session = vi.hoisted(() => ({ client: vi.fn(), identity: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({ requirePractitionerWithStudio: session.identity }));
vi.mock("@/lib/supabase/server", () => ({ createClient: session.client }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/waitlist/send-time-fit", () => ({ computeConsultationFit: vi.fn() }));
vi.mock("@/lib/waitlist/over-invite-port", () => ({ previewSelection: vi.fn() }));
vi.mock("@/app/(app)/settings/waitlist/over-invite/actions", () => ({
  retryFailedDeliveriesAction: vi.fn(),
  retryUnknownDeliveriesAction: vi.fn(),
  stopBatchAction: vi.fn(),
  sendOverInviteAction: vi.fn(),
}));

const batch = (id: string, quantity: number) => ({ id, quantity, confirmed_at: "2026-10-01", fit_shown: 2, live_shown: 1 });
const item = (batch_id: string, state: string, reason_class: string | null = null) => ({ batch_id, state, reason_class });
const failed = () => Response.json({ message: "private detail" }, { status: 403 });

async function render(
  batches: ReturnType<typeof batch>[] | null,
  items: (query: URLSearchParams) => Response,
  practitioner = { role: "owner", user_id: "user" },
) {
  const reads: URLSearchParams[] = [];
  session.identity.mockResolvedValue({ practitioner, studio: { id: "studio" } });
  session.client.mockResolvedValue(createClient("http://example.test", "fixture-key", {
    global: { fetch: async (url) => {
      const { pathname, searchParams } = new URL(String(url));
      reads.push(searchParams);
      if (pathname.endsWith("/services")) return Response.json([{ id: "service", name: "Consultation" }]);
      if (pathname.endsWith("/waitlist_invitation_batches")) return batches ? Response.json(batches) : failed();
      if (pathname.endsWith("/waitlist_invitation_batch_items")) return items(searchParams);
      return failed();
    } },
  }));
  const html = renderToStaticMarkup(await OverInvitePage({}));
  return { html, reads, itemReads: reads.filter((q) => q.has("batch_id")) };
}

afterEach(() => vi.restoreAllMocks());

describe("owner invitation history", () => {
  it.each([{ role: "member", user_id: "user" }, { role: "owner", user_id: "" }])("refuses $role with user '$user_id' before reading", async (who) => {
    const { html, reads } = await render([], failed, who);
    expect(html).toContain("Only studio owners");
    expect(reads).toHaveLength(0);
  });

  it("skips item reads for an empty history without reporting an error", async () => {
    const { html, reads } = await render([], failed);
    expect(reads).toHaveLength(2);
    expect(html).toContain("Consultation");
    expect(html).not.toContain('role="alert"');
  });

  it("reads just the ten shown batches together, with separate progress, stop targets and retry totals", async () => {
    const now = Date.parse("2026-12-01T10:00:00Z");
    vi.spyOn(Date, "now").mockReturnValue(now);
    const batches = Array.from({ length: 10 }, (_, i) => batch("b" + i, 2));
    const { html, reads, itemReads } = await render(batches, () => Response.json([
      item("b1", "pending"), item("b0", "sent"), item("b1", "failed", "delivery_refused"),
      item("b0", "unknown"),
      ...[119999, 120000].map((age) => ({ ...item("b2", "issued"), issued_at: new Date(now - age).toISOString() })),
      ...batches.slice(3).flatMap(({ id }) => [item(id, "sent"), item(id, "sent")]),
    ]));
    expect(reads).toHaveLength(3);
    expect(reads.every((q) => q.get("studio_id") === "eq.studio")).toBe(true);
    expect(reads[0].get("limit")).toBe("10");
    expect(reads[0].get("order")).toBe("confirmed_at.desc");
    expect(itemReads[0].get("batch_id")).toBe("in.(b0,b1,b2,b3,b4,b5,b6,b7,b8,b9)");
    expect(itemReads[0].get("select")).toBe("batch_id,state,reason_class,issued_at");
    const rows = html.split('data-testid="batch-progress"').slice(1);
    expect(rows).toHaveLength(10);
    expect(rows[0]).toContain("1 sent · 0 waiting to send");
    expect(rows[1]).toContain("0 sent · 1 waiting to send");
    expect(rows[2]).toContain("1 sending now · 0 refused by the email provider · 1 outcome unknown");
    expect(html.match(/name="batchId" value="[^"]+"/g)).toEqual(['name="batchId" value="b1"']);
    expect(html).toContain("Retry 1 of the 1 refused");
    expect(html).toContain("Retry 1 of the 1 whose outcome is unknown");
  });

  it.each([999, 1000, 1001])("counts all %i items despite a low recorded quantity", async (size) => {
    const rows = Array.from({ length: size }, (_, i) => item(i % 2 ? "a" : "b", "sent"));
    const { html, itemReads } = await render([batch("a", 1), batch("b", 1)], (q) => {
      const offset = Number(q.get("offset"));
      return Response.json(rows.slice(offset, offset + Number(q.get("limit"))));
    });
    expect(itemReads.map((q) => q.get("offset"))).toEqual(size < 1000 ? ["0"] : ["0", "1000"]);
    expect(itemReads.every((q) => q.get("order") === "id.asc" && q.get("limit") === "1000")).toBe(true);
    expect(html.match(/\d+ sent ·/g)).toEqual([Math.floor(size / 2) + " sent ·", Math.ceil(size / 2) + " sent ·"]);
  });

  it.each([200, 201])("bounds the extra batch IDs for %i chosen recipients", async (total) => {
    const { itemReads } = await render([batch("a", 100), batch("b", total - 100)], () => Response.json([]));
    expect(itemReads).toHaveLength(total === 200 ? 1 : 2);
  });

  it("keeps the smaller projection for large histories, even when some items have disappeared", async () => {
    const { html, itemReads } = await render([batch("a", 999), batch("b", 999)], (q) =>
      Response.json(q.get("batch_id") === "eq.a" ? Array(999).fill(item("a", "sent")) : []));
    expect(itemReads.map((q) => q.get("batch_id"))).toEqual(["eq.a", "eq.b"]);
    expect(itemReads.every((q) => q.get("select") === "state,reason_class,issued_at")).toBe(true);
    expect(html.match(/999 chosen/g)).toHaveLength(2);
    expect(html.match(/\d+ sent ·/g)).toEqual(["999 sent ·", "0 sent ·"]);
  });

  it("reads progress again after a worker finishes sending", async () => {
    const batches = [batch("a", 1), batch("b", 1)];
    const load = (state: string) => render(batches, () => Response.json([item("a", "sent"), item("b", state)]));
    const first = await load("claimed");
    const next = await load("sent");
    expect(first.html).toContain("Stop sending the rest");
    expect(first.html).toContain("Waiting invitations have not been sent");
    expect(next.html).not.toContain("Waiting invitations have not been sent");
    expect(next.html).not.toContain("Stop sending the rest");
    expect(next.html.match(/1 sent ·/g)).toHaveLength(2);
  });

  it.each(["batches", "grouped", "single", "later grouped", "later single", "unexpected batch"])("reports unavailable history without partial controls on %s failure", async (failure) => {
    const batches = failure.includes("single") ? [batch("a", 1000)] : [batch("a", 1), batch("b", 1)];
    const { html } = await render(failure === "batches" ? null : batches, (q) => {
      if (failure === "unexpected batch") return Response.json([item("other", "pending")]);
      if (failure.startsWith("later") && q.get("offset") === "0") return Response.json(Array(1000).fill(item("a", "pending")));
      return failed();
    });
    expect(html).toContain('role="alert"');
    expect(html).toContain("invitation history");
    expect(html).toContain("Refresh status");
    expect(html).toContain("Consultation");
    expect(html).not.toMatch(/private detail|batch-progress|confirmRetry|name="batchId"/);
  });
});
