import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("server-only", () => ({}));
const state = vi.hoisted(() => ({
  allowed: true,
  rows: new Map<string, Record<string, unknown>>(),
  lookups: 0,
  redirects: [] as string[],
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-real-ip": "203.0.113.9" }) }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    state.redirects.push(to);
    throw new Error("NEXT_REDIRECT");
  },
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc: (_fn: string, args: { p_id_hash: string }) => ({
      abortSignal: async () => {
        state.lookups += 1;
        const row = state.rows.get(args.p_id_hash);
        return { data: row ? [row] : [], error: null };
      },
    }),
  }),
}));
vi.mock("@/lib/rate-limit/public", () => ({
  limitShortLinkResolve: async () => (state.allowed ? { allowed: true } : { allowed: false, retryAfterSeconds: 60 }),
}));

import Page, { metadata } from "@/app/i/[id]/page";
import { newSmsShortId, sealSmsShortLink } from "@/lib/sms/short-links";

const DEST = `/manage/${"p".repeat(100)}.${"s".repeat(43)}`;
const render = async (id: string) => renderToStaticMarkup(await Page({ params: Promise.resolve({ id }) }));
const INTAKE = `/intake/${"q".repeat(100)}.${"s".repeat(43)}`;
function issue(expiresAt: Date): string {
  const id = newSmsShortId();
  const s = sealSmsShortLink(id, "manage", [{ kind: "manage", path: DEST, expiresAt: expiresAt.toISOString() }]);
  state.rows.set(s.idHash, { purpose: "manage", nonce: s.nonce, ciphertext: s.ciphertext, expires_at: expiresAt.toISOString() });
  return id;
}
function issueAppointment(intakeAt: Date, manageAt: Date, purpose = "appointment"): string {
  const id = newSmsShortId();
  const s = sealSmsShortLink(id, "appointment", [
    { kind: "intake", path: INTAKE, expiresAt: intakeAt.toISOString() },
    { kind: "manage", path: DEST, expiresAt: manageAt.toISOString() },
  ]);
  const rowAt = new Date(Math.max(intakeAt.getTime(), manageAt.getTime()));
  state.rows.set(s.idHash, { purpose, nonce: s.nonce, ciphertext: s.ciphertext, expires_at: rowAt.toISOString() });
  return id;
}
const hrefs = (html: string) => [...html.matchAll(/href="(\/(?:intake|manage)\/[^"]+)"/g)].map((m) => m[1]);
const neighbour = (id: string, i: number) => id.slice(0, i) + (id[i] === "A" ? "B" : "A") + id.slice(i + 1);

beforeEach(() => {
  state.allowed = true;
  state.rows.clear();
  state.lookups = 0;
  state.redirects = [];
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("the short link page", () => {
  it("redirects a live short link to the long link's own page, which keeps every expiry, single-use and studio check", async () => {
    const id = issue(new Date(Date.now() + 3_600_000));
    await expect(render(id)).rejects.toThrow("NEXT_REDIRECT");
    expect(state.redirects).toEqual([DEST]);
  });

  it("answers a random id, neighbouring ids, an expired id, a malformed id and a rate-limited request with one identical page", async () => {
    const live = issue(new Date(Date.now() + 3_600_000));
    const expired = issue(new Date(Date.now() - 1_000));
    const pages = [
      await render(newSmsShortId()),
      await render(neighbour(live, 0)),
      await render(neighbour(live, 21)),
      await render(expired),
      await render("not-a-short-id"),
    ];
    state.allowed = false;
    pages.push(await render(live));
    expect(new Set(pages).size).toBe(1);
    expect(pages[0]).toContain("This link can&#x27;t be used right now.");
    expect(pages[0]).not.toContain(live);
    expect(state.redirects).toEqual([]);
    expect(state.lookups).toBe(5);
  });

  it("shows an appointment link as two plain buttons to the long-link pages, and nothing else about the client or visit", async () => {
    const soon = new Date(Date.now() + 3_600_000);
    const html = await render(issueAppointment(soon, soon));
    expect(hrefs(html)).toEqual([INTAKE, DEST]);
    expect(html).toContain("Intake form");
    expect(html).toContain("Manage appointment");
    expect(html).not.toMatch(/<a [^>]*rel="prefetch"|<link [^>]*prefetch/);
    expect(state.redirects).toEqual([]);
  });

  it("drops the intake button once the intake token has expired, and shows the generic page when both have", async () => {
    const soon = new Date(Date.now() + 3_600_000);
    const past = new Date(Date.now() - 1_000);
    expect(hrefs(await render(issueAppointment(past, soon)))).toEqual([DEST]);
    const generic = await render(newSmsShortId());
    expect(await render(issueAppointment(past, past))).toBe(generic);
  });

  it("a row whose stored purpose was tampered with opens nothing and shows the generic page", async () => {
    const soon = new Date(Date.now() + 3_600_000);
    const generic = await render(newSmsShortId());
    expect(await render(issueAppointment(soon, soon, "manage"))).toBe(generic);
    expect(await render(issueAppointment(soon, soon, "intake"))).toBe(generic);
    state.allowed = false;
    expect(await render(issueAppointment(soon, soon))).toBe(generic);
  });

  it("is never indexed and sends no referrer", () => {
    expect(metadata.robots).toEqual({ index: false, follow: false });
    expect(metadata.referrer).toBe("no-referrer");
  });
});
