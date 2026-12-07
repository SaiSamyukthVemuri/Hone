import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { LEGACY_GRACE_STARTED_ENV, LEGACY_GRACE_STUDIOS_ENV, LEGACY_GRACE_UNTIL_ENV } from "@/lib/sms/legacy-consent-grace";
import { readFileSync } from "node:fs";
import {
  formatGraceLastDay,
  graceNoticeText,
  graceUntilFor,
  loadLegacyGraceRoster,
  readGraceClientRows,
  readGraceSender,
  type GraceClientRow,
  type LegacyGraceRoster,
} from "@/lib/sms/legacy-grace-roster";

const { renderToStaticMarkup } = await import("react-dom/server");
const { createElement } = await import("react");
const { LegacyGraceNotice, LegacyGraceBadge } = await import("@/components/sms-legacy-grace");

// Sam, 6 Dec: the grace is VISIBLE to the practitioner. A studio-level notice with the expiry date ("Texts to N clients continue under
// their earlier consent through <last day>"), the list of clients on grace with their consent-renewal status and a slot for the sms-copy lane's
// "Request text consent" action, and a badge on each such client's chart. All of it disappears when the grace ends or is not configured.

const A = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-12-06T12:00:00Z");
const ENV = { [LEGACY_GRACE_STUDIOS_ENV]: A, [LEGACY_GRACE_STARTED_ENV]: "2026-12-05", [LEGACY_GRACE_UNTIL_ENV]: "2027-01-31T08:00:00Z" };
const SWITCHES_ON = { send_confirmation_sms: true, send_24h_sms_reminders: true, send_2h_sms_reminders: true };
// The shared whole gate reads the grace through the send path's own verdict, which reads the PROCESS env (as in production); keep the
// process env equal to the env the roster is given.
const savedEnv = { ...process.env };
beforeEach(() => {
  Object.assign(process.env, ENV);
});
afterEach(() => {
  process.env = { ...savedEnv };
});
const SENDER = "+16045550100";
const SENT = { ok: true as const, senderE164: SENDER };
// Codex P2 4818895769: a studio off HONE_SMS_STUDIO_ALLOWLIST sends nothing; here a studio can be taken off it.
const allow = vi.hoisted(() => ({ off: new Set<string>() }));
vi.mock("@/lib/sms/studio-allowlist", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/sms/studio-allowlist")>();
  return { ...real, studioMaySendSms: (id: unknown) => typeof id === "string" && !allow.off.has(id) };
});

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
    const r = await loadLegacyGraceRoster({ admin: admin(FACTS, calls), studioId: A, switches: SWITCHES_ON, env: ENV, now: NOW, sender: SENT, clients: CLIENTS });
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
    expect(await loadLegacyGraceRoster({ admin: admin(FACTS), studioId: A, switches: SWITCHES_ON, env: {}, now: NOW, sender: SENT, clients: reader })).toBeNull();
    expect(reads).toBe(0);
    const r = await loadLegacyGraceRoster({ admin: admin(FACTS), studioId: A, switches: SWITCHES_ON, env: ENV, now: NOW, sender: SENT, clients: reader });
    expect(reads).toBe(1);
    expect(r).toEqual({ until: new Date("2027-01-31T08:00:00Z"), onGrace: [], uncheckedCount: 0, listFailed: true });
    const html = renderToStaticMarkup(createElement(LegacyGraceNotice, { roster: r, timeZone: "America/Toronto" }) as ReactNode);
    expect(html).toContain("through January 30, 2027. The list could not be loaded right now.");
  });

  it("expiry: past the end date, or not configured, or another studio: no roster and no reads", async () => {
    for (const [env, studio, now] of [
      [ENV, A, new Date("2027-01-31T08:00:00Z")],
      [{}, A, NOW],
      [ENV, "22222222-2222-4222-8222-222222222222", NOW],
    ] as const) {
      const calls: string[] = [];
      expect(await loadLegacyGraceRoster({ admin: admin(FACTS, calls), studioId: studio, switches: SWITCHES_ON, env, now, sender: SENT, clients: CLIENTS })).toBeNull();
      expect(calls).toEqual([]);
    }
  });
});

// Codex P2 4818680409: the roster's client read was ONE query, and PostgREST returns at most max_rows (1000) rows, so a larger studio's
// notice undercounted and left out clients whose texts stop when the grace ends. It now pages every matching client through the shared
// export paginator (stable id order, boundary-checked), and any page failure is the visible "could not be loaded" state, never a partial list.
describe("the client read is complete above the 1000-row cap", () => {
  const BIG = Array.from({ length: 2500 }, (_, i) => row(`c${String(i).padStart(5, "0")}`, `Client ${i}`, `+1 647 555 ${String(i).padStart(4, "0")}`));
  const BIG_FACTS = Object.fromEntries(BIG.map((c, i) => [`+1647555${String(i).padStart(4, "0")}`, legacy(`+1647555${String(i).padStart(4, "0")}`)]));
  // A table that serves pages the way PostgREST does: ordered by id, clamped to 1000 rows per response, optionally failing one page.
  function table(rows: GraceClientRow[], opts: { failFrom?: number } = {}) {
    const ordered = [...rows].sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
    const calls: Array<[number, number]> = [];
    const page = (from: number, to: number) => {
      calls.push([from, to]);
      if (opts.failFrom !== undefined && from >= opts.failFrom) return Promise.resolve({ data: null, error: { message: "page failed" } });
      return Promise.resolve({ data: ordered.slice(from, Math.min(to + 1, from + 1000)), error: null });
    };
    return { page, calls };
  }

  it("2,500 matching clients: every one is read, once, in stable id order, across pages", async () => {
    const shuffled = [...BIG].reverse();
    const t = table(shuffled);
    const rows = await readGraceClientRows(t.page);
    expect(rows).not.toBeNull();
    expect(rows!.length).toBe(2500);
    expect(new Set(rows!.map((r) => r.id)).size).toBe(2500);
    expect(rows!.map((r) => r.id)).toEqual(BIG.map((r) => r.id));
    expect(t.calls.length).toBeGreaterThan(2);
  });

  it("2,500 legacy clients give a complete count and list in the notice", async () => {
    const t = table(BIG);
    const r = await loadLegacyGraceRoster({ admin: admin(BIG_FACTS), studioId: A, switches: SWITCHES_ON, env: ENV, now: NOW, sender: SENT, clients: () => readGraceClientRows(t.page) });
    expect(r!.listFailed).toBeUndefined();
    expect(r!.onGrace.length).toBe(2500);
    expect(r!.uncheckedCount).toBe(0);
    expect(graceNoticeText(r!.onGrace.length, r!.until, "America/Toronto")).toContain("Texts to 2500 clients");
  });

  it("a failure on page 2 is the could-not-be-loaded state: no partial list, no partial count", async () => {
    const t = table(BIG, { failFrom: 900 });
    expect(await readGraceClientRows(t.page)).toBeNull();
    const r = await loadLegacyGraceRoster({ admin: admin(BIG_FACTS), studioId: A, switches: SWITCHES_ON, env: ENV, now: NOW, sender: SENT, clients: () => readGraceClientRows(t.page) });
    expect(r).toEqual({ until: new Date("2027-01-31T08:00:00Z"), onGrace: [], uncheckedCount: 0, listFailed: true });
  });

  it("the clients page reads the roster's clients only through the paginator, ordered by id", () => {
    const page = readFileSync("app/(app)/clients/page.tsx", "utf8");
    const i = page.indexOf("loadStudioLegacyGraceRoster(studio,");
    expect(i).toBeGreaterThan(-1);
    const call = page.slice(i, page.indexOf("});", i));
    expect(call).toMatch(/readGraceClientRows\(\(from, to\) =>/);
    expect(call).toMatch(/\.order\("id", \{ ascending: true \}\)\s*\.range\(from, to\)/);
    // The paginator, not a hand-rolled loop or a single select.
    const lib = readFileSync("lib/sms/legacy-grace-roster.ts", "utf8");
    expect(lib).toMatch(/import \{[^}]*fetchAllRows[^}]*\} from "@\/lib\/export\/paginate"/);
    expect(lib).toMatch(/fetchAllRows<GraceClientRow>\(makePage, \{ rowKey: \(r\) => r\.id \}\)/);
  });
});

describe("the notice", () => {
  it("names the count and the end date in the studio's time zone", () => {
    expect(graceNoticeText(2, new Date("2027-01-31T08:00:00Z"), "America/Toronto")).toBe(
      "Texts to 2 clients continue under their earlier consent through January 30, 2027.",
    );
    expect(graceNoticeText(1, new Date("2027-01-31T08:00:00Z"), "America/Vancouver")).toBe(
      "Texts to 1 client continue under their earlier consent through January 30, 2027.",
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
    expect(html).toContain("Texts to 2 clients continue under their earlier consent through January 30, 2027.");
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

// Privacy addendum O.2 note 2: one meaning for the printed date everywhere. UNTIL is exclusive, so the printed date is the LAST local day
// on which texts are sent: the studio-local calendar day before UNTIL's local day, said as "through {last day}". The grace config is unchanged.
describe("the printed grace date is the last day, said as 'through'", () => {
  it("UNTIL at local midnight prints the day before", () => {
    expect(formatGraceLastDay(new Date("2027-02-08T05:00:00Z"), "America/Toronto")).toBe("February 7, 2027");
  });
  it("UNTIL part-way through a day still prints the day before (never a day texts stop on)", () => {
    expect(formatGraceLastDay(new Date("2027-02-08T15:00:00Z"), "America/Toronto")).toBe("February 7, 2027");
  });
  it("across a DST change it is the calendar day before, not 24 hours before", () => {
    // 2027-03-15 00:00 in Toronto (EDT) is 04:00Z; 24 hours earlier is 2027-03-13 23:00 local, which would print the 13th.
    expect(formatGraceLastDay(new Date("2027-03-15T04:00:00Z"), "America/Toronto")).toBe("March 14, 2027");
  });
  it("in another time zone it is that zone's day", () => {
    expect(formatGraceLastDay(new Date("2027-02-08T08:00:00Z"), "America/Vancouver")).toBe("February 7, 2027");
    expect(formatGraceLastDay(new Date("2027-02-08T08:00:00Z"), "America/Toronto")).toBe("February 7, 2027");
  });
  it("every printed surface says 'through', never 'until {date}'", () => {
    for (const f of [
      "lib/sms/legacy-grace-roster.ts",
      "lib/sms/legacy-grace-format.ts",
      "components/sms-legacy-grace.tsx",
      "app/(app)/clients/[id]/TextConsentRequestCard.tsx",
      "app/text-consent/[token]/page.tsx",
      "lib/sms/consent-request.ts",
    ]) {
      expect(readFileSync(f, "utf8"), f).not.toMatch(/until \$?\{(formatGrace|graceUntil)/);
    }
  });
});

describe("the chart badge", () => {
  it("shows the end date for a client on grace; nothing otherwise", () => {
    const html = renderToStaticMarkup(createElement(LegacyGraceBadge, { until: new Date("2027-01-31T08:00:00Z"), timeZone: "America/Toronto" }) as ReactNode);
    expect(html).toContain("Texts: earlier consent through January 30, 2027");
    expect(html).toContain("data-legacy-grace-badge");
    expect(renderToStaticMarkup(createElement(LegacyGraceBadge, { until: null, timeZone: "America/Toronto" }) as ReactNode)).toBe("");
  });
});

// Privacy addendum L: when the studio's own sender does not resolve (none approved, ambiguous, unreadable, or operator-paused) the studio
// sends NOTHING, so no client is "on grace" and nothing may claim texts "continue". The roster says texts are not being sent instead.
describe("a studio whose sender does not resolve sends nothing, and the roster says so", () => {
  const MG = `MG${"a".repeat(32)}`;
  /** resolve_approved_studio_sms_sender and studio_sms_pause_state answers; every client's facts are legacy-only and unstopped. */
  function senderAdmin(resolve: { data: unknown; error: unknown } | "throw", pause: { data: unknown; error: unknown }, calls: string[] = []) {
    return {
      rpc: (fn: string, args: Record<string, string>) => {
        calls.push(fn);
        if (fn === "resolve_approved_studio_sms_sender") return resolve === "throw" ? Promise.reject(new Error("x")) : Promise.resolve(resolve);
        if (fn === "studio_sms_pause_state") return Promise.resolve(pause);
        return Promise.resolve({ data: legacy(args.p_phone), error: null });
      },
    } as unknown as SupabaseClient;
  }
  const NOT_PAUSED = { data: { paused: false }, error: null };
  const PAUSED = { data: { paused: true }, error: null };
  const ONE = { data: [{ messaging_service_sid: MG, phone_number: SENDER }], error: null };
  const CASES = {
    unresolved: { resolve: { data: [], error: null }, pause: NOT_PAUSED, state: "not_sending" },
    ambiguous: {
      resolve: { data: [...ONE.data, { messaging_service_sid: MG, phone_number: "+16045550101" }], error: null },
      pause: NOT_PAUSED,
      state: "not_sending",
    },
    read_failure: { resolve: { data: null, error: { message: "x" } }, pause: NOT_PAUSED, state: "not_sending" },
    read_throws: { resolve: "throw" as const, pause: NOT_PAUSED, state: "not_sending" },
    // 0427 returns no sender for a paused studio; the pause read tells the two apart.
    paused: { resolve: { data: [], error: null }, pause: PAUSED, state: "paused" },
    // An unreadable pause state is never claimed as a pause.
    pause_unreadable: { resolve: { data: [], error: null }, pause: { data: null, error: { message: "x" } }, state: "not_sending" },
  } as const;

  for (const [name, c] of Object.entries(CASES)) {
    it(`${name}: the not-sending state, no client list, no client read, no "continue" claim, no chart badge`, async () => {
      const calls: string[] = [];
      const a = senderAdmin(c.resolve, c.pause, calls);
      const sender = await readGraceSender(a, A);
      expect(sender.ok).toBe(false);
      let listReads = 0;
      const r = await loadLegacyGraceRoster({ admin: a, studioId: A, switches: SWITCHES_ON, env: ENV, now: NOW, sender, clients: async () => ((listReads += 1), CLIENTS) });
      expect(r).not.toBeNull();
      expect(r!.notSending).toBe(c.state);
      expect(r!.onGrace).toEqual([]);
      expect(listReads).toBe(0);
      expect(calls).not.toContain("sms_send_permission_facts");
      for (const cl of CLIENTS) expect(graceUntilFor(r, cl.id)).toBeNull();
      const html = renderToStaticMarkup(
        createElement(LegacyGraceNotice, { roster: r, timeZone: "America/Toronto", requestConsentHref: (id: string) => `/clients/${id}` }) as ReactNode,
      );
      expect(html).toContain(c.state === "paused" ? "Texts from this studio are paused right now." : "Texts are not being sent from this studio right now.");
      expect(html).not.toMatch(/continue|earlier consent|until|data-grace-client|Request text consent|could not be checked/);
    });
  }

  it("a studio off the SMS allowlist: the not-sending state even with its sender resolved, and nothing is read", async () => {
    const calls: string[] = [];
    const a = senderAdmin(ONE, NOT_PAUSED, calls);
    allow.off = new Set([A]);
    try {
      const sender = await readGraceSender(a, A);
      expect(sender).toEqual({ ok: false, paused: false });
      const r = await loadLegacyGraceRoster({ admin: a, studioId: A, switches: SWITCHES_ON, env: ENV, now: NOW, sender, clients: CLIENTS });
      expect(r!.notSending).toBe("not_sending");
      expect(r!.onGrace).toEqual([]);
      expect(calls).not.toContain("sms_send_permission_facts");
      expect(graceUntilFor(r, "c1")).toBeNull();
      const html = renderToStaticMarkup(createElement(LegacyGraceNotice, { roster: r, timeZone: "America/Toronto" }) as ReactNode);
      expect(html).toContain("Texts are not being sent from this studio right now.");
      expect(html).not.toMatch(/continue|earlier consent|until/);
    } finally {
      allow.off = new Set();
    }
  });

  it("CONTROL: with the studio's own sender resolved, the same clients ARE on grace and badged", async () => {
    const a = senderAdmin(ONE, NOT_PAUSED);
    const sender = await readGraceSender(a, A);
    expect(sender).toEqual({ ok: true, senderE164: SENDER });
    const r = await loadLegacyGraceRoster({ admin: a, studioId: A, switches: SWITCHES_ON, env: ENV, now: NOW, sender, clients: CLIENTS });
    expect(r!.notSending).toBeUndefined();
    expect(r!.onGrace.map((x) => x.clientId)).toEqual(["c1", "c2", "c3", "c4", "c7"]);
    expect(graceUntilFor(r, "c1")?.toISOString()).toBe("2027-01-31T08:00:00.000Z");
    expect(graceUntilFor(r, "c5")).toBeNull();
    expect(graceUntilFor(null as LegacyGraceRoster | null, "c1")).toBeNull();
  });
});
