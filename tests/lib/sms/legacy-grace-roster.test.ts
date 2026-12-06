import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { LEGACY_GRACE_STARTED_ENV, LEGACY_GRACE_STUDIOS_ENV, LEGACY_GRACE_UNTIL_ENV } from "@/lib/sms/legacy-consent-grace";
import { graceNoticeText, loadLegacyGraceRoster, type GraceClientRow } from "@/lib/sms/legacy-grace-roster";

const { renderToStaticMarkup } = await import("react-dom/server");
const { createElement } = await import("react");
const { LegacyGraceNotice, LegacyGraceBadge } = await import("@/components/sms-legacy-grace");

// Sam, 6 Dec: the grace is VISIBLE to the practitioner. A studio-level notice with the expiry date ("Texts to N clients continue under
// their earlier consent until <date>"), the list of clients on grace with their consent-renewal status and a slot for the sms-copy lane's
// "Request text consent" action, and a badge on each such client's chart. All of it disappears when the grace ends or is not configured.

const A = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-12-06T12:00:00Z");
const ENV = { [LEGACY_GRACE_STUDIOS_ENV]: A, [LEGACY_GRACE_STARTED_ENV]: "2026-12-05", [LEGACY_GRACE_UNTIL_ENV]: "2027-01-31T08:00:00Z" };
const SENDER = "+16045550100";

const row = (id: string, name: string, phone: string | null, extra: Partial<GraceClientRow> = {}): GraceClientRow => ({
  id,
  name,
  preferred_name: null,
  phone,
  sms_consent_at: "2025-03-01T00:00:00Z",
  sms_opt_out_source: null,
  sms_opted_out_at: null,
  archived_at: null,
  ...extra,
});

// The 0410 facts per phone, as the RPC returns them.
function admin(byPhone: Record<string, unknown>, calls: string[] = []) {
  return {
    rpc: (_fn: string, args: { p_phone: string }) => {
      calls.push(args.p_phone);
      const data = byPhone[args.p_phone];
      return Promise.resolve(data === "fail" ? { data: null, error: { message: "x" } } : { data, error: null });
    },
  } as unknown as SupabaseClient;
}
const legacy = (phone: string, keywords: unknown[] = []) => ({ phone, purposes: [], unworded_consent: true, keywords });
const worded = (phone: string) => ({ phone, purposes: ["appointment_confirmations", "appointment_reminders"], unworded_consent: true, keywords: [] });

const CLIENTS = [
  row("c1", "Ada", "+1 647 555 0101"),
  row("c2", "Ben", "+1 647 555 0102"),
  row("c3", "Cy", "+1 647 555 0103"),
  row("c4", "Di", "+1 647 555 0104"),
  row("c5", "Eve", "+1 647 555 0105", { sms_consent_at: null }),
  row("c6", "Fay", "+1 647 555 0106", { archived_at: "2026-01-01T00:00:00Z" }),
  row("c7", "Gus", "+1 647 555 0107"),
];
const FACTS = {
  "+16475550101": legacy("+16475550101"),
  "+16475550102": worded("+16475550102"),
  "+16475550103": legacy("+16475550103", [{ sender: SENDER, last_stop_at: "2026-12-01T00:00:00Z", last_start_at: null }]),
  "+16475550104": legacy("+16475550104"),
  "+16475550107": "fail",
};

describe("the roster", () => {
  it("lists only legacy-only, unstopped, active clients as on grace; renewed and stopped are not counted; a failed read is visible", async () => {
    const calls: string[] = [];
    const r = await loadLegacyGraceRoster({ admin: admin(FACTS, calls), studioId: A, env: ENV, now: NOW, sender: SENDER, clients: CLIENTS });
    expect(r).not.toBeNull();
    expect(r!.until.toISOString()).toBe("2027-01-31T08:00:00.000Z");
    expect(r!.onGrace.map((c) => [c.clientId, c.renewal])).toEqual([
      ["c1", "not_renewed"],
      ["c4", "not_renewed"],
    ]);
    expect(r!.uncheckedCount).toBe(1);
    // A client with no row consent, or archived, is never read at all.
    expect(calls.sort()).toEqual(["+16475550101", "+16475550102", "+16475550103", "+16475550104", "+16475550107"]);
  });

  it("the client list is read only when the studio has a current grace; a failed list read is said, not hidden", async () => {
    let reads = 0;
    const reader = async () => {
      reads += 1;
      return null;
    };
    expect(await loadLegacyGraceRoster({ admin: admin(FACTS), studioId: A, env: {}, now: NOW, sender: SENDER, clients: reader })).toBeNull();
    expect(reads).toBe(0);
    const r = await loadLegacyGraceRoster({ admin: admin(FACTS), studioId: A, env: ENV, now: NOW, sender: SENDER, clients: reader });
    expect(reads).toBe(1);
    expect(r).toEqual({ until: new Date("2027-01-31T08:00:00Z"), onGrace: [], uncheckedCount: 0, listFailed: true });
    const html = renderToStaticMarkup(createElement(LegacyGraceNotice, { roster: r, timeZone: "America/Toronto" }) as ReactNode);
    expect(html).toContain("until January 31, 2027. The list could not be loaded right now.");
  });

  it("expiry: past the end date, or not configured, or another studio: no roster and no reads", async () => {
    for (const [env, studio, now] of [
      [ENV, A, new Date("2027-01-31T08:00:00Z")],
      [{}, A, NOW],
      [ENV, "22222222-2222-4222-8222-222222222222", NOW],
    ] as const) {
      const calls: string[] = [];
      expect(await loadLegacyGraceRoster({ admin: admin(FACTS, calls), studioId: studio, env, now, sender: SENDER, clients: CLIENTS })).toBeNull();
      expect(calls).toEqual([]);
    }
  });
});

describe("the notice", () => {
  it("names the count and the end date in the studio's time zone", () => {
    expect(graceNoticeText(2, new Date("2027-01-31T08:00:00Z"), "America/Toronto")).toBe(
      "Texts to 2 clients continue under their earlier consent until January 31, 2027.",
    );
    expect(graceNoticeText(1, new Date("2027-01-31T08:00:00Z"), "America/Vancouver")).toBe(
      "Texts to 1 client continue under their earlier consent until January 31, 2027.",
    );
  });

  const roster = {
    until: new Date("2027-01-31T08:00:00Z"),
    onGrace: [
      { clientId: "c1", displayName: "Ada", renewal: "not_renewed" as const },
      { clientId: "c4", displayName: "Di", renewal: "not_renewed" as const },
    ],
    uncheckedCount: 1,
  };
  const render = (props: Record<string, unknown>) =>
    renderToStaticMarkup(createElement(LegacyGraceNotice, { roster, timeZone: "America/Toronto", ...props } as never) as ReactNode);

  it("renders the notice, each client with a chart link and renewal status, and the unchecked count", () => {
    const html = render({});
    expect(html).toContain("Texts to 2 clients continue under their earlier consent until January 31, 2027.");
    expect(html).toContain('href="/clients/c1"');
    expect(html).toContain('href="/clients/c4"');
    expect(html.match(/data-grace-client=/g)).toHaveLength(2);
    expect(html.match(/Not renewed yet/g)).toHaveLength(2);
    expect(html).toContain("1 client could not be checked right now.");
    expect(html).not.toMatch(/\+1|647/);
  });

  it("offers the request action only when the consent-request path provides one", () => {
    expect(render({})).not.toContain("Request text consent");
    const html = render({ requestConsentHref: (id: string) => `/clients/${id}/text-consent` });
    expect(html).toContain('href="/clients/c1/text-consent"');
    expect(html.match(/Request text consent/g)).toHaveLength(2);
  });

  it("renders nothing without a roster (no grace, or expired)", () => {
    expect(render({ roster: null })).toBe("");
  });
});

describe("the chart badge", () => {
  it("shows the end date for a client on grace; nothing otherwise", () => {
    const html = renderToStaticMarkup(createElement(LegacyGraceBadge, { until: new Date("2027-01-31T08:00:00Z"), timeZone: "America/Toronto" }) as ReactNode);
    expect(html).toContain("Texts: earlier consent until January 31, 2027");
    expect(html).toContain("data-legacy-grace-badge");
    expect(renderToStaticMarkup(createElement(LegacyGraceBadge, { until: null, timeZone: "America/Toronto" }) as ReactNode)).toBe("");
  });
});
