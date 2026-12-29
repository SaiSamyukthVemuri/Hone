import { createGoogleRestClient } from "@/lib/google-calendar/sync/google-rest-client";
import { drainCalendarSyncQueue, type WorkerRoutePorts } from "@/lib/google-calendar/sync/worker-runtime";
import { describe, expect, it, vi } from "vitest";
import { buildEventMarker, deriveEventId } from "@/lib/google-calendar/sync/event-id";
import type { GoogleError } from "@/lib/google-calendar/sync/errors";
import type { DeleteSuccess, EventSuccess, GoogleFailure, GoogleRestClient } from "@/lib/google-calendar/sync/google-rest-client";
import type { SyncOperationContext } from "@/lib/google-calendar/sync/handler";
import type { ClaimedJob, JobResult } from "@/lib/google-calendar/sync/job-result";
import { OpsStoreError } from "@/lib/google-calendar/sync/link-transition-store";
import type { AppointmentState, LinkRow, OpsLinkStore, TransitionArgs, TransitionResult } from "@/lib/google-calendar/sync/link-transition-store";
import { createCalendarSyncOperations } from "@/lib/google-calendar/sync/operations";
const STUDIO = "s1";
const CONN = "c1";
const APPT = "a1";
const LINK_ID = "l1";
const CAL = "cal";
function job(over: Partial<ClaimedJob> = {}): ClaimedJob {
  return {
    id: "job-1", studioId: STUDIO, connectionId: CONN, opType: "event.create",
    honeEntityType: "appointment", honeEntityId: APPT, payload: { sync_version: 3 },
    idempotencyKey: "k", attempts: 1, maxAttempts: 8, claimToken: "tok",
    leaseExpiresAt: "2026-07-15T00:00:00Z", priority: 100, ...over,
  };
}
function appt(over: Partial<AppointmentState> = {}): AppointmentState {
  return { id: APPT, studioId: STUDIO, status: "confirmed", syncVersion: 3, startsAt: "2026-07-15T14:00:00Z", endsAt: "2026-07-15T15:00:00Z", studioTimezone: "UTC", ...over };
}
function link(over: Partial<LinkRow> = {}): LinkRow {
  return { id: LINK_ID, studioId: STUDIO, connectionId: CONN, honeEntityType: "appointment", honeEntityId: APPT, googleCalendarId: CAL, googleEventId: null, googleIcalUid: null, googleEtag: null, lastHoneVersion: 0, syncStatus: "pending", deletedAt: null, ...over };
}
function ctx(over: Partial<ClaimedJob> = {}): SyncOperationContext {
  return { job: job(over), accessToken: "at", connection: { writeCalendarId: CAL } as never };
}
const evOk = (event: Record<string, unknown>, etag: string | null = "etag-1", status = 200): EventSuccess => ({ ok: true, status, event, etag });
const err = (kind: GoogleError["kind"], status: number | null, code: string, retryAfterSeconds: number | null = null): GoogleFailure => ({ ok: false, error: { kind, status, code, retryAfterSeconds } });
const notFound = () => err("not_found", 404, "google_http_404");
const conflict = () => err("conflict", 409, "google_http_409");
const pcf = () => err("precondition_failed", 412, "google_http_412");
const scope403 = () => err("insufficient_scope", 403, "google_insufficient_scope");
const rate429 = () => err("rate_limited", 429, "google_http_429", 30);
const auth401 = () => err("token_expired", 401, "google_http_401");
const netTimeout = () => err("transient", null, "network_timeout");
const delOk = (): DeleteSuccess => ({ ok: true, status: 204 });
const evMarker = (linkId: string, extra: Record<string, unknown> = {}) => ({ id: deriveEventId(STUDIO, linkId), status: "confirmed", extendedProperties: { private: buildEventMarker(linkId) }, ...extra });
function rest(over: Partial<GoogleRestClient> = {}): GoogleRestClient {
  return {
    refreshToken: vi.fn(),
    getEvent: vi.fn(async () => notFound()),
    insertEvent: vi.fn(async () => evOk(evMarker(LINK_ID))),
    patchEvent: vi.fn(async () => evOk(evMarker(LINK_ID))),
    deleteEvent: vi.fn(async () => delOk()),
    ...over,
  };
}
type StoreOpts = { link?: LinkRow | null; appt?: AppointmentState | null; transitionResult?: (a: TransitionArgs) => TransitionResult };
function store(opts: StoreOpts = {}) {
  let active: LinkRow | null = opts.link ?? null;
  const byId = new Map<string, LinkRow>();
  if (active) byId.set(active.id, active);
  const appointment = opts.appt ?? null;
  const calls: TransitionArgs[] = [];
  const s: OpsLinkStore = {
    loadActiveLinkByEntity: vi.fn(async () => active),
    loadLinkById: vi.fn(async (id: string) => byId.get(id) ?? null),
    loadLinkForJob: vi.fn(async (id: string, studioId: string, connectionId: string) => {
      const l = byId.get(id) ?? null;
      return l && l.studioId === studioId && l.connectionId === connectionId ? l : null;
    }),
    loadAppointmentState: vi.fn(async () => appointment),
    transition: vi.fn(async (a: TransitionArgs): Promise<TransitionResult> => {
      calls.push(a);
      if (opts.transitionResult) return opts.transitionResult(a);
      if (a.action === "mark_deleted" && active?.id === a.linkId) {
        byId.set(active.id, { ...active, deletedAt: "now", syncStatus: "deleted" });
        active = null;
      }
      if (a.action === "rotate_for_recreate") {
        if (active) byId.set(active.id, { ...active, deletedAt: "now", syncStatus: "deleted" });
        const fresh = { ...(opts.link as LinkRow), id: "fresh-link", googleEventId: null, googleEtag: null, googleIcalUid: null, lastHoneVersion: 0, syncStatus: "pending", deletedAt: null };
        byId.set(fresh.id, fresh);
        active = fresh;
        return { status: "ok", code: "rotated", linkId: "fresh-link" };
      }
      if ((a.action === "bind_confirmed" || a.action === "update_confirmed") && active && active.id === a.linkId) {
        active = { ...active, googleEventId: a.googleEventId ?? null, googleEtag: a.googleEtag ?? null, lastHoneVersion: a.expectedSourceVersion ?? 0, syncStatus: "synced" };
        byId.set(active.id, active);
      }
      return { status: "ok", code: a.action };
    }),
  };
  return { store: s, calls };
}
function run(opType: ClaimedJob["opType"], deps: { rest: GoogleRestClient; store: OpsLinkStore; invalidateAccessToken?: (c: string) => void }, c: SyncOperationContext): Promise<JobResult> {
  return createCalendarSyncOperations({ invalidateAccessToken: () => {}, ...deps })[opType]!(c);
}
describe("create / placeholder create-and-bind", () => {
  it("normal create: insert -> validate -> bind -> ok", async () => {
    const r = rest();
    const { store: st, calls } = store({ link: link(), appt: appt() });
    const res = await run("event.create", { rest: r, store: st }, ctx());
    expect(res).toEqual({ code: "ok" });
    expect((r.insertEvent as ReturnType<typeof vi.fn>).mock.calls[0][0].event.id).toBe(deriveEventId(STUDIO, LINK_ID));
    const bind = calls.find((c) => c.action === "bind_confirmed");
    expect(bind?.expectedSourceVersion).toBe(3);
  });
  it("placeholder event.update -> create-and-bind (no direct real PATCH of a bound event)", async () => {
    const r = rest();
    const { store: st, calls } = store({ link: link(), appt: appt() });
    const res = await run("event.update", { rest: r, store: st }, ctx({ opType: "event.update" }));
    expect(res).toEqual({ code: "ok" });
    expect(r.insertEvent).toHaveBeenCalledTimes(1);
    expect(calls.some((c) => c.action === "bind_confirmed")).toBe(true);
  });
  it("duplicate replay of an applied link -> ok_noop_superseded, no Google call", async () => {
    const r = rest();
    const { store: st } = store({ link: link({ googleEventId: deriveEventId(STUDIO, LINK_ID), lastHoneVersion: 3 }), appt: appt() });
    const res = await run("event.create", { rest: r, store: st }, ctx());
    expect(res).toEqual({ code: "ok_noop_superseded" });
    expect(r.insertEvent).not.toHaveBeenCalled();
    expect(r.getEvent).not.toHaveBeenCalled();
  });
  it("409 duplicate with marker but incomplete payload requires PATCH before binding", async () => {
    const r = rest({ insertEvent: vi.fn(async () => conflict()), getEvent: vi.fn(async () => evOk(evMarker(LINK_ID), "etag-get")) });
    const { store: st, calls } = store({ link: link(), appt: appt() });
    const res = await run("event.create", { rest: r, store: st }, ctx());
    expect(res).toEqual({ code: "ok" });
    expect(r.patchEvent).toHaveBeenCalledTimes(1);
    expect((r.patchEvent as ReturnType<typeof vi.fn>).mock.calls[0][0].etag).toBe("etag-get");
    expect(calls.some((c) => c.action === "bind_confirmed")).toBe(true);
  });
  it("409 duplicate -> GET foreign marker -> terminal_conflict, no bind", async () => {
    const r = rest({ insertEvent: vi.fn(async () => conflict()), getEvent: vi.fn(async () => evOk(evMarker("other"))) });
    const { store: st, calls } = store({ link: link(), appt: appt() });
    const res = await run("event.create", { rest: r, store: st }, ctx());
    expect(res.code).toBe("terminal_conflict");
    expect(r.patchEvent).not.toHaveBeenCalled();
    expect(calls.some((c) => c.action === "bind_confirmed")).toBe(false);
  });
  it("409 -> GET cancelled+marker -> rotate -> create under a fresh id", async () => {
    const r = rest({
      insertEvent: vi.fn().mockResolvedValueOnce(conflict()).mockResolvedValueOnce(evOk(evMarker("fresh-link"))),
      getEvent: vi.fn(async () => evOk(evMarker(LINK_ID, { status: "cancelled" }))),
    });
    const { store: st, calls } = store({ link: link(), appt: appt() });
    const res = await run("event.create", { rest: r, store: st }, ctx());
    expect(res).toEqual({ code: "ok" });
    expect(calls.some((c) => c.action === "rotate_for_recreate")).toBe(true);
    expect(calls.find((c) => c.action === "bind_confirmed")?.linkId).toBe("fresh-link");
  });
  it("insert timeout (ambiguous) -> GET-first reconciliation, no duplicate", async () => {
    const r = rest({ insertEvent: vi.fn(async () => netTimeout()), getEvent: vi.fn(async () => evOk(evMarker(LINK_ID), "etag-get")) });
    const { store: st, calls } = store({ link: link(), appt: appt() });
    const res = await run("event.create", { rest: r, store: st }, ctx());
    expect(res).toEqual({ code: "ok" });
    expect(r.getEvent).toHaveBeenCalledTimes(1);
    expect(calls.some((c) => c.action === "bind_confirmed")).toBe(true);
  });
  it("insert 2xx then bind rejected (stale claim) -> ok_noop_superseded", async () => {
    const r = rest();
    const { store: st } = store({ link: link(), appt: appt(), transitionResult: () => ({ status: "rejected", code: "stale_token" }) });
    expect((await run("event.create", { rest: r, store: st }, ctx())).code).toBe("ok_noop_superseded");
  });
  it("moved_link_conflict on bind -> terminal_conflict; foreign_event_conflict -> terminal_conflict", async () => {
    const r1 = rest();
    const s1 = store({ link: link(), appt: appt(), transitionResult: () => ({ status: "rejected", code: "moved_link_conflict" }) });
    expect((await run("event.create", { rest: r1, store: s1.store }, ctx())).code).toBe("terminal_conflict");
    const r2 = rest();
    const s2 = store({ link: link(), appt: appt(), transitionResult: () => ({ status: "rejected", code: "foreign_event_conflict" }) });
    expect((await run("event.create", { rest: r2, store: s2.store }, ctx())).code).toBe("terminal_conflict");
  });
  it("bound_older_version -> routes to the real update path", async () => {
    let n = 0;
    const r = rest({ patchEvent: vi.fn(async () => evOk(evMarker(LINK_ID))) });
    const { store: st, calls } = store({ link: link(), appt: appt(), transitionResult: (a) => {
      if (a.action === "bind_confirmed") { n++; return n === 1 ? { status: "rejected", code: "bound_older_version" } : { status: "ok", code: "bound" }; }
      return { status: "ok", code: a.action };
    } });
    const res = await run("event.create", { rest: r, store: st }, ctx());
    expect(res.code).toBe("ok");
    expect(calls.filter((c) => c.action === "bind_confirmed").length).toBeGreaterThanOrEqual(1);
  });
});
describe("response validation (§7)", () => {
  const cases: Array<[string, Record<string, unknown>, string | null, string]> = [
    ["mismatched id -> conflict", evMarker(LINK_ID, { id: "wrong-id" }), "e", "terminal_conflict"],
    ["mismatched marker -> conflict", evMarker("other", { id: deriveEventId(STUDIO, LINK_ID) }), "e", "terminal_conflict"],
  ];
  for (const [name, event, etag, expected] of cases) {
    it(name, async () => {
      const r = rest({ insertEvent: vi.fn(async () => evOk(event, etag)), getEvent: vi.fn(async () => evOk(evMarker(LINK_ID))) });
      const { store: st } = store({ link: link(), appt: appt() });
      expect((await run("event.create", { rest: r, store: st }, ctx())).code).toBe(expected);
    });
  }
  it("cancelled 2xx (ours) -> rotate -> create fresh -> ok (never bind cancelled)", async () => {
    const r = rest({
      insertEvent: vi.fn().mockResolvedValueOnce(evOk(evMarker(LINK_ID, { status: "cancelled" }))).mockResolvedValueOnce(evOk(evMarker("fresh-link"))),
    });
    const { store: st, calls } = store({ link: link(), appt: appt() });
    expect((await run("event.create", { rest: r, store: st }, ctx())).code).toBe("ok");
    expect(calls.some((c) => c.action === "rotate_for_recreate")).toBe(true);
  });
  it("missing id / missing marker / missing etag -> GET reconcile then bind", async () => {
    const pairs: Array<[Record<string, unknown>, string | null]> = [
      [{ status: "confirmed", extendedProperties: { private: buildEventMarker(LINK_ID) } }, "e"],
      [evMarker(LINK_ID, { extendedProperties: {} }), "e"],
      [evMarker(LINK_ID), null],
    ];
    for (const [bad, etag] of pairs) {
      const r = rest({ insertEvent: vi.fn(async () => evOk(bad, etag)), getEvent: vi.fn(async () => evOk(evMarker(LINK_ID), "etag-get")) });
      const { store: st } = store({ link: link(), appt: appt() });
      expect((await run("event.create", { rest: r, store: st }, ctx()))).toEqual({ code: "ok" });
      expect(r.getEvent).toHaveBeenCalled();
    }
  });
  it("GET recovery still unverified -> retry_transient (never bind)", async () => {
    const r = rest({ insertEvent: vi.fn(async () => evOk(evMarker(LINK_ID), null)), getEvent: vi.fn(async () => evOk({ id: deriveEventId(STUDIO, LINK_ID), status: "confirmed", extendedProperties: {} }, "e")) });
    const { store: st, calls } = store({ link: link(), appt: appt() });
    const res = await run("event.create", { rest: r, store: st }, ctx());
    expect(res.code).toBe("retry_transient");
    expect(calls.some((c) => c.action === "bind_confirmed")).toBe(false);
  });
});
describe("real update", () => {
  const realLink = () => link({ googleEventId: deriveEventId(STUDIO, LINK_ID), googleEtag: "etag-old", lastHoneVersion: 2 });
  it("patch 2xx -> update_confirmed -> ok (If-Match + marker in body)", async () => {
    const r = rest();
    const { store: st, calls } = store({ link: realLink(), appt: appt() });
    const res = await run("event.update", { rest: r, store: st }, ctx({ opType: "event.update" }));
    expect(res).toEqual({ code: "ok" });
    const p = (r.patchEvent as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(p.etag).toBe("etag-old");
    expect(p.event.extendedProperties.private).toEqual(buildEventMarker(LINK_ID));
    expect(calls.some((c) => c.action === "update_confirmed")).toBe(true);
  });
  it("412 -> GET verifies OUR marker -> re-fence -> reapply -> ok", async () => {
    const r = rest({ patchEvent: vi.fn().mockResolvedValueOnce(pcf()).mockResolvedValueOnce(evOk(evMarker(LINK_ID), "etag-new")), getEvent: vi.fn(async () => evOk(evMarker(LINK_ID), "etag-new")) });
    const { store: st } = store({ link: realLink(), appt: appt() });
    expect((await run("event.update", { rest: r, store: st }, ctx({ opType: "event.update" }))).code).toBe("ok");
    expect(r.getEvent).toHaveBeenCalledTimes(1);
  });
  it("412 -> GET foreign/mismatched marker -> terminal_conflict, no reapply", async () => {
    const r = rest({ patchEvent: vi.fn(async () => pcf()), getEvent: vi.fn(async () => evOk(evMarker("other"))) });
    const { store: st } = store({ link: realLink(), appt: appt() });
    expect((await run("event.update", { rest: r, store: st }, ctx({ opType: "event.update" }))).code).toBe("terminal_conflict");
    expect((r.patchEvent as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);
  });
  it("404 / cancelled -> rotate to a fresh id (never bind cancelled)", async () => {
    const r1 = rest({ patchEvent: vi.fn(async () => notFound()), insertEvent: vi.fn(async () => evOk(evMarker("fresh-link"))) });
    const s1 = store({ link: realLink(), appt: appt() });
    const res1 = await run("event.update", { rest: r1, store: s1.store }, ctx({ opType: "event.update" }));
    expect(res1).toEqual({ code: "ok" });
    expect(s1.calls.some((c) => c.action === "rotate_for_recreate")).toBe(true);
    const r2 = rest({ patchEvent: vi.fn(async () => evOk(evMarker(LINK_ID, { status: "cancelled" }))), insertEvent: vi.fn(async () => evOk(evMarker("fresh-link"))) });
    const s2 = store({ link: realLink(), appt: appt() });
    await run("event.update", { rest: r2, store: s2.store }, ctx({ opType: "event.update" }));
    expect(s2.calls.some((c) => c.action === "rotate_for_recreate")).toBe(true);
    expect(s2.calls.some((c) => c.action === "update_confirmed")).toBe(false);
  });
  it("scope loss -> terminal_insufficient_scope; rate limit -> retry_rate_limited", async () => {
    const s1 = store({ link: realLink(), appt: appt() });
    expect((await run("event.update", { rest: rest({ patchEvent: vi.fn(async () => scope403()) }), store: s1.store }, ctx({ opType: "event.update" }))).code).toBe("terminal_insufficient_scope");
    const s2 = store({ link: realLink(), appt: appt() });
    expect((await run("event.update", { rest: rest({ patchEvent: vi.fn(async () => rate429()) }), store: s2.store }, ctx({ opType: "event.update" }))).code).toBe("retry_rate_limited");
  });
});
describe("delete + GET-verified placeholder orphan recovery", () => {
  const realLink = () => link({ googleEventId: deriveEventId(STUDIO, LINK_ID), googleEtag: "etag-1" });
  const delCtx = () => ctx({ opType: "event.delete", payload: { sync_version: 3 } });
  it("real delete 2xx / 404 -> converged", async () => {
    const s1 = store({ link: realLink(), appt: appt({ status: "cancelled" }) });
    expect((await run("event.delete", { rest: rest(), store: s1.store }, delCtx())).code).toBe("ok_noop_tombstone_deleted");
    const s2 = store({ link: realLink(), appt: appt({ status: "cancelled" }) });
    expect((await run("event.delete", { rest: rest({ deleteEvent: vi.fn(async () => notFound()) }), store: s2.store }, delCtx())).code).toBe("ok_noop_tombstone_deleted");
  });
  it("real delete 412 -> GET verifies OUR marker -> delete with fresh etag", async () => {
    const r = rest({ deleteEvent: vi.fn().mockResolvedValueOnce(pcf()).mockResolvedValueOnce(delOk()), getEvent: vi.fn(async () => evOk(evMarker(LINK_ID), "etag-new")) });
    const { store: st } = store({ link: realLink(), appt: appt({ status: "cancelled" }) });
    expect((await run("event.delete", { rest: r, store: st }, delCtx())).code).toBe("ok_noop_tombstone_deleted");
    expect(r.getEvent).toHaveBeenCalledTimes(1);
  });
  it("real delete 412 -> GET foreign marker -> terminal_conflict, no delete", async () => {
    const r = rest({ deleteEvent: vi.fn(async () => pcf()), getEvent: vi.fn(async () => evOk(evMarker("other"))) });
    const { store: st } = store({ link: realLink(), appt: appt({ status: "cancelled" }) });
    expect((await run("event.delete", { rest: r, store: st }, delCtx())).code).toBe("terminal_conflict");
    expect((r.deleteEvent as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);
  });
  it("placeholder: live+marker -> delete; cancelled -> no delete; 404 -> no delete; foreign -> conflict", async () => {
    const p1 = store({ link: link(), appt: appt({ status: "cancelled" }) });
    const r1 = rest({ getEvent: vi.fn(async () => evOk(evMarker(LINK_ID))) });
    expect((await run("event.delete", { rest: r1, store: p1.store }, delCtx())).code).toBe("ok_noop_tombstone_deleted");
    expect(r1.deleteEvent).toHaveBeenCalledTimes(1);
    const p2 = store({ link: link(), appt: appt({ status: "cancelled" }) });
    const r2 = rest({ getEvent: vi.fn(async () => evOk(evMarker(LINK_ID, { status: "cancelled" }))) });
    expect((await run("event.delete", { rest: r2, store: p2.store }, delCtx())).code).toBe("ok_noop_tombstone_deleted");
    expect(r2.deleteEvent).not.toHaveBeenCalled();
    const p3 = store({ link: link(), appt: appt({ status: "cancelled" }) });
    const r3 = rest({ getEvent: vi.fn(async () => notFound()) });
    expect((await run("event.delete", { rest: r3, store: p3.store }, delCtx())).code).toBe("ok_noop_tombstone_deleted");
    expect(r3.deleteEvent).not.toHaveBeenCalled();
    const p4 = store({ link: link(), appt: appt({ status: "cancelled" }) });
    const r4 = rest({ getEvent: vi.fn(async () => evOk(evMarker("other"))) });
    expect((await run("event.delete", { rest: r4, store: p4.store }, delCtx())).code).toBe("terminal_conflict");
    expect(r4.deleteEvent).not.toHaveBeenCalled();
  });
  it("entity-less orphan delete: link from another studio/connection -> terminal_conflict, no Google call", async () => {
    const foreign = link({ id: "orphan-1", studioId: "OTHER", connectionId: "OTHERC", googleEventId: "ev" });
    const st = store({ link: foreign });
    const r = rest();
    const c: SyncOperationContext = { job: job({ opType: "event.delete", honeEntityType: null, honeEntityId: null, payload: { hone_link_id: "orphan-1" } }), accessToken: "at", connection: { writeCalendarId: CAL } as never };
    const res = await run("event.delete", { rest: r, store: st.store }, c);
    expect(res.code).toBe("terminal_conflict");
    expect(r.getEvent).not.toHaveBeenCalled();
    expect(r.deleteEvent).not.toHaveBeenCalled();
  });
  it("timed_block delete is fail-closed", async () => {
    expect(await run("event.delete", { rest: rest(), store: store({}).store }, ctx({ opType: "event.delete", honeEntityType: "timed_block" }))).toEqual({ code: "retry_ineligible", errorCode: "operation_not_implemented" });
  });
});
describe("DB read failure (§8) and 401 invalidation (§9)", () => {
  for (const method of ["loadActiveLinkByEntity", "loadAppointmentState"] as const) {
    it(`${method} throw -> retry_transient, no Google call`, async () => {
      const { store: st } = store({ link: link(), appt: appt() });
      (st[method] as ReturnType<typeof vi.fn>).mockImplementation(async () => { throw new OpsStoreError(method); });
      const r = rest();
      const res = await run("event.create", { rest: r, store: st }, ctx());
      expect(res.code).toBe("retry_transient");
      expect(r.insertEvent).not.toHaveBeenCalled();
    });
  }
  it("replacement-link reload (loadLinkById) throw after rotation -> retry_transient", async () => {
    const r = rest({ patchEvent: vi.fn(async () => notFound()) });
    const { store: st } = store({ link: link({ googleEventId: deriveEventId(STUDIO, LINK_ID), googleEtag: "e", lastHoneVersion: 2 }), appt: appt() });
    (st.loadLinkById as ReturnType<typeof vi.fn>).mockImplementation(async () => { throw new OpsStoreError("loadLinkById"); });
    expect((await run("event.update", { rest: r, store: st }, ctx({ opType: "event.update" }))).code).toBe("retry_transient");
  });
  it("Google 401 -> invalidateAccessToken(connectionId) is called, result retry_transient", async () => {
    const invalidate = vi.fn();
    const r = rest({ insertEvent: vi.fn(async () => auth401()) });
    const { store: st } = store({ link: link(), appt: appt() });
    const res = await run("event.create", { rest: r, store: st, invalidateAccessToken: invalidate }, ctx());
    expect(res.code).toBe("retry_transient");
    expect(invalidate).toHaveBeenCalledWith(CONN);
  });
});
describe("update 2xx verification (§2)", () => {
  const realLink = () => link({ googleEventId: deriveEventId(STUDIO, LINK_ID), googleEtag: "e-old", lastHoneVersion: 2 });
  const upd = () => ctx({ opType: "event.update" });
  it("mismatched id / mismatched marker on PATCH 2xx -> terminal_conflict, update_confirmed NEVER called", async () => {
    for (const bad of [evMarker(LINK_ID, { id: "wrong" }), evMarker("other", { id: deriveEventId(STUDIO, LINK_ID) })]) {
      const r = rest({ patchEvent: vi.fn(async () => evOk(bad, "e")) });
      const { store: st, calls } = store({ link: realLink(), appt: appt() });
      expect((await run("event.update", { rest: r, store: st }, upd())).code).toBe("terminal_conflict");
      expect(calls.some((c) => c.action === "update_confirmed")).toBe(false);
    }
  });
  it("cancelled PATCH 2xx -> rotate (never update_confirmed)", async () => {
    const r = rest({ patchEvent: vi.fn(async () => evOk(evMarker(LINK_ID, { status: "cancelled" }), "e")), insertEvent: vi.fn(async () => evOk(evMarker("fresh-link"))) });
    const { store: st, calls } = store({ link: realLink(), appt: appt() });
    await run("event.update", { rest: r, store: st }, upd());
    expect(calls.some((c) => c.action === "rotate_for_recreate")).toBe(true);
    expect(calls.some((c) => c.action === "update_confirmed")).toBe(false);
  });
  it("missing id / missing marker / missing etag / malformed on PATCH 2xx -> GET reconcile; NEVER persist from the unverified response", async () => {
    const pairs: Array<[Record<string, unknown>, string | null]> = [
      [{ status: "confirmed", extendedProperties: { private: buildEventMarker(LINK_ID) } }, "e"],
      [evMarker(LINK_ID, { extendedProperties: {} }), "e"],
      [evMarker(LINK_ID), null],
      [{}, "e"],
    ];
    for (const [bad, etag] of pairs) {
      const r = rest({ patchEvent: vi.fn(async () => evOk(bad, etag)), getEvent: vi.fn(async () => evOk(evMarker(LINK_ID), "e-get")) });
      const { store: st, calls } = store({ link: realLink(), appt: appt() });
      expect((await run("event.update", { rest: r, store: st }, upd())).code).toBe("ok");
      expect(r.getEvent).toHaveBeenCalledTimes(1);
      const uc = calls.find((c) => c.action === "update_confirmed");
      expect(uc?.googleEtag).toBe("e-get");
    }
  });
  it("PATCH needs_get -> GET still unverified -> retry_transient (no persist)", async () => {
    const r = rest({ patchEvent: vi.fn(async () => evOk(evMarker(LINK_ID), null)), getEvent: vi.fn(async () => evOk({ id: deriveEventId(STUDIO, LINK_ID), status: "confirmed", extendedProperties: {} }, "e")) });
    const { store: st, calls } = store({ link: realLink(), appt: appt() });
    expect((await run("event.update", { rest: r, store: st }, upd())).code).toBe("retry_transient");
    expect(calls.some((c) => c.action === "update_confirmed")).toBe(false);
  });
});
describe("fresh-ETag required on recovery paths (§3)", () => {
  const realLink = () => link({ googleEventId: deriveEventId(STUDIO, LINK_ID), googleEtag: "e-old" });
  const noEtag = (linkId: string, extra: Record<string, unknown> = {}) => evOk(evMarker(linkId, extra), "");
  it("412 PATCH + GET without ETag -> no second PATCH (retry_transient)", async () => {
    const r = rest({ patchEvent: vi.fn(async () => pcf()), getEvent: vi.fn(async () => noEtag(LINK_ID)) });
    const { store: st } = store({ link: realLink(), appt: appt() });
    expect((await run("event.update", { rest: r, store: st }, ctx({ opType: "event.update" }))).code).toBe("retry_transient");
    expect((r.patchEvent as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);
  });
  it("412 DELETE + GET without ETag -> no second DELETE (retry_transient)", async () => {
    const r = rest({ deleteEvent: vi.fn(async () => pcf()), getEvent: vi.fn(async () => noEtag(LINK_ID)) });
    const { store: st } = store({ link: realLink(), appt: appt({ status: "cancelled" }) });
    expect((await run("event.delete", { rest: r, store: st }, ctx({ opType: "event.delete", payload: { sync_version: 3 } }))).code).toBe("retry_transient");
    expect((r.deleteEvent as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);
  });
  it("placeholder GET without ETag -> no DELETE (retry_transient)", async () => {
    const r = rest({ getEvent: vi.fn(async () => noEtag(LINK_ID)) });
    const { store: st } = store({ link: link(), appt: appt({ status: "cancelled" }) });
    expect((await run("event.delete", { rest: r, store: st }, ctx({ opType: "event.delete", payload: { sync_version: 3 } }))).code).toBe("retry_transient");
    expect(r.deleteEvent).not.toHaveBeenCalled();
  });
  it("adopt GET without ETag -> no PATCH (retry_transient)", async () => {
    const r = rest({ insertEvent: vi.fn(async () => conflict()), getEvent: vi.fn(async () => noEtag(LINK_ID)) });
    const { store: st } = store({ link: link(), appt: appt() });
    expect((await run("event.create", { rest: r, store: st }, ctx())).code).toBe("retry_transient");
    expect(r.patchEvent).not.toHaveBeenCalled();
  });
});
describe("re-fence DELETE follow-up (§4) — state changes between GET and the 2nd DELETE", () => {
  const realLink = () => link({ googleEventId: deriveEventId(STUDIO, LINK_ID), googleEtag: "e-old" });
  const del = () => ctx({ opType: "event.delete", payload: { sync_version: 3 } });
  function delete412Setup(refenceLink: LinkRow | null, refenceAppt: AppointmentState | null) {
    const r = rest({ deleteEvent: vi.fn(async () => pcf()), getEvent: vi.fn(async () => evOk(evMarker(LINK_ID), "e-get")) });
    const { store: st } = store({ link: realLink(), appt: appt({ status: "cancelled" }) });
    (st.loadActiveLinkByEntity as ReturnType<typeof vi.fn>).mockResolvedValueOnce(realLink()).mockResolvedValue(refenceLink);
    (st.loadAppointmentState as ReturnType<typeof vi.fn>).mockResolvedValueOnce(appt({ status: "cancelled" })).mockResolvedValue(refenceAppt);
    return { r, st };
  }
  it("appointment re-confirmed at a newer version -> no 2nd DELETE (superseded)", async () => {
    const { r, st } = delete412Setup(realLink(), appt({ status: "confirmed", syncVersion: 9 }));
    const res = await run("event.delete", { rest: r, store: st }, del());
    expect(res.code).toBe("ok_noop_superseded");
    expect((r.deleteEvent as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);
  });
  it("reschedule rebind (active link now null for this entity) -> no 2nd DELETE", async () => {
    const { r, st } = delete412Setup(null, appt({ status: "cancelled" }));
    const res = await run("event.delete", { rest: r, store: st }, del());
    expect(res.code).toBe("ok_noop_no_active_link");
    expect((r.deleteEvent as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);
  });
  it("active link changed (different link id) -> no 2nd DELETE", async () => {
    const { r, st } = delete412Setup(link({ id: "other-link", googleEventId: deriveEventId(STUDIO, LINK_ID), googleEtag: "e-old" }), appt({ status: "cancelled" }));
    const res = await run("event.delete", { rest: r, store: st }, del());
    expect(res.code).toBe("ok_noop_superseded");
    expect((r.deleteEvent as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);
  });
  it("destination calendar changed -> no 2nd DELETE (retry_ineligible)", async () => {
    const { r, st } = delete412Setup(link({ googleEventId: deriveEventId(STUDIO, LINK_ID), googleEtag: "e-old", googleCalendarId: "OTHER-CAL" }), appt({ status: "cancelled" }));
    const res = await run("event.delete", { rest: r, store: st }, del());
    expect(res.code).toBe("retry_ineligible");
    expect((r.deleteEvent as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);
  });
});
describe("permanent 4xx (§6) and 401 invalidation-once (§7)", () => {
  it("permanent_error (400/405) from a provider call -> terminal_conflict", async () => {
    const r = rest({ insertEvent: vi.fn(async () => err("permanent_error", 400, "google_http_400")) });
    const { store: st } = store({ link: link(), appt: appt() });
    expect((await run("event.create", { rest: r, store: st }, ctx())).code).toBe("terminal_conflict");
  });
  it("401 invalidates the per-connection token EXACTLY once, returns retry_transient", async () => {
    const invalidate = vi.fn();
    const r = rest({ insertEvent: vi.fn(async () => auth401()) });
    const { store: st } = store({ link: link(), appt: appt() });
    const res = await run("event.create", { rest: r, store: st, invalidateAccessToken: invalidate }, ctx());
    expect(res.code).toBe("retry_transient");
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledWith(CONN);
  });
});
describe("operation calendar alignment (§3/§4-8)", () => {
  it("current write calendar differs from the link calendar -> retry_ineligible, zero provider calls", async () => {
    const r = rest();
    const { store: st } = store({ link: link(), appt: appt() });
    const c: SyncOperationContext = { job: job(), accessToken: "at", connection: { writeCalendarId: "OTHER-CAL" } as never };
    const res = await run("event.create", { rest: r, store: st }, c);
    expect(res).toEqual({ code: "retry_ineligible", errorCode: "calendar_alignment" });
    expect(r.insertEvent).not.toHaveBeenCalled();
    expect(r.getEvent).not.toHaveBeenCalled();
  });
  it("null/empty current write calendar -> retry_ineligible, zero provider calls", async () => {
    const r = rest();
    const { store: st } = store({ link: link(), appt: appt() });
    const c: SyncOperationContext = { job: job(), accessToken: "at", connection: { writeCalendarId: null } as never };
    expect((await run("event.create", { rest: r, store: st }, c))).toEqual({ code: "retry_ineligible", errorCode: "calendar_alignment" });
    expect(r.insertEvent).not.toHaveBeenCalled();
  });
});

describe("calendar fault recovery", () => {
  it.each([
    [2101, "event.create"],
    [2102, "event.update"],
  ] as const)("[seed %i] %s response lost after Google commits", async (seed, opType) => {
    const id = `link-${seed}`;
    const eventId = deriveEventId(STUDIO, id);
    const updating = opType === "event.update";
    const original = updating ? { googleEventId: eventId, googleEtag: "old", lastHoneVersion: 2 } : {};
    const { store: st, calls } = store({ link: link({ id, ...original }), appt: appt() });
    let remote: Record<string, unknown> | null = updating ? evMarker(id, { etag: "old" }) : null;
    const mutations: string[] = [];
    const client = createGoogleRestClient({
      fetchImpl: async (_url, init) => {
        if (init?.method === "GET") {
          return Response.json({ ...remote, start: { dateTime: "2026-07-15T14:00:00+00:00", timeZone: "UTC" } });
        }
        if (init?.method === "POST" && remote) return Response.json({}, { status: 409 });
        if (init?.method === "PATCH" && new Headers(init.headers).get("If-Match") !== remote?.etag) {
          return Response.json({}, { status: 412 });
        }
        mutations.push(String(init?.method));
        remote = { ...remote, ...JSON.parse(String(init?.body)), status: "confirmed", etag: `accepted-${mutations.length}` };
        if (mutations.length === 1) throw new DOMException("lost acknowledgement", "AbortError");
        return Response.json(remote);
      },
    });
    const attempt = (n: number) => run(opType, { store: st, rest: client }, ctx({ opType, attempts: n, claimToken: `claim-${n}` }));
    if (updating) expect(await attempt(1)).toMatchObject({ code: "retry_transient", errorCode: "network_timeout" });
    expect(await attempt(updating ? 2 : 1)).toEqual({ code: "ok" });
    expect(await attempt(3)).toEqual({ code: "ok_noop_superseded" });
    expect(mutations).toEqual([updating ? "PATCH" : "POST"]);
    expect(remote).toMatchObject({ id: eventId, status: "confirmed", start: { dateTime: "2026-07-15T14:00:00.000Z" } });
    expect(calls.map(c => c.action)).toEqual([updating ? "update_confirmed" : "bind_confirmed"]);
    expect(await st.loadLinkById(id)).toMatchObject({
      googleEventId: eventId, googleEtag: "accepted-1", lastHoneVersion: 3, syncStatus: "synced",
    });
  });

  it("repairs drift after a timeout even when the ownership marker and times match", async () => {
    const { store: st } = store({ link: link(), appt: appt() });
    let remote: Record<string, unknown> = {};
    const client = rest({
      insertEvent: async ({ event }) => {
        remote = { ...event, status: "confirmed", visibility: "public" };
        return netTimeout();
      },
      getEvent: async () => evOk(remote, "changed"),
      patchEvent: vi.fn<GoogleRestClient["patchEvent"]>(async ({ event }) => {
        remote = { ...remote, ...event };
        return evOk(remote, "fixed");
      }),
    });
    expect(await run("event.create", { store: st, rest: client }, ctx())).toEqual({ code: "ok" });
    expect(client.patchEvent).toHaveBeenCalledOnce();
    expect(remote.visibility).toBe("private");
    expect(await st.loadLinkById(LINK_ID)).toMatchObject({ googleEtag: "fixed", syncStatus: "synced" });
  });

  it("[seed 2103] cancellation before a stale create never resurrects the appointment", async () => {
    const seed = 2103;
    const id = `link-${seed}`;
    const { store: st, calls } = store({
      link: link({ id }), appt: appt({ status: "cancelled", syncVersion: seed }),
    });
    const client = rest();
    const deps = { rest: client, store: st };
    const cancel = ctx({ opType: "event.delete", payload: { sync_version: seed, hone_link_id: id } });
    const create = ctx({ id: "older", payload: { sync_version: seed - 1 } });
    expect(await run("event.delete", deps, cancel)).toEqual({ code: "ok_noop_tombstone_deleted" });
    expect(await run("event.create", deps, create)).toEqual({ code: "ok_noop_superseded" });
    expect(await run("event.delete", deps, cancel)).toEqual({ code: "ok_noop_tombstone_deleted" });
    expect(await st.loadLinkById(id)).toMatchObject({ syncStatus: "deleted", googleEventId: null });
    expect(calls.map(c => c.action)).toEqual(["mark_deleted"]);
    expect(client.insertEvent).not.toHaveBeenCalled();
    expect(client.patchEvent).not.toHaveBeenCalled();
    expect(client.deleteEvent).not.toHaveBeenCalled();
  });

  it("[seed 2104] restart after a committed claim and before the first API call", async () => {
    const seed = 2104;
    let now = Date.UTC(2026, 6, 15) + seed;
    let lease = 0;
    let attempts = 0;
    let done = false;
    const id = `link-${seed}`;
    const client = rest({ insertEvent: vi.fn(async () => evOk(evMarker(id))) });
    const { store: st, calls } = store({ link: link({ id }), appt: appt() });
    const ports: WorkerRoutePorts = {
      rng: () => (seed % 100) / 100,
      async claim() {
        if (done || now < lease) return [];
        lease = now + 300_000;
        attempts++;
        return [job({ attempts, claimToken: `claim-${attempts}`, leaseExpiresAt: new Date(lease).toISOString() })];
      },
      handle: claimed => run(claimed.opType, { rest: client, store: st }, { ...ctx(), job: claimed }),
      async record(result) {
        if (result.claimToken !== `claim-${attempts}`) return "stale_token";
        done = result.ok;
        lease = 0;
        return done ? "done" : "pending";
      },
    };
    const drain = () => drainCalendarSyncQueue(ports, { startedAt: now, deadlineMs: now + 50_000, now: () => now });
    const [abandoned] = await ports.claim(1);
    now = Date.parse(abandoned.leaseExpiresAt) - 1;
    expect(await drain()).toMatchObject({ no_work: true });
    expect(client.insertEvent).not.toHaveBeenCalled();
    now++;
    expect(await drain()).toMatchObject({ recorded_done: 1, record_errors: 0 });
    expect(await drain()).toMatchObject({ no_work: true });
    expect({ attempts, done, lease }).toEqual({ attempts: 2, done: true, lease: 0 });
    expect(client.insertEvent).toHaveBeenCalledOnce();
    expect(calls.map(c => c.claimToken)).toEqual(["claim-2"]);
    expect(await st.loadLinkById(id)).toMatchObject({ googleEventId: deriveEventId(STUDIO, id), syncStatus: "synced" });
  });
});
