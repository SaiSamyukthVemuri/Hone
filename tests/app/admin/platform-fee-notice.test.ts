// @vitest-environment jsdom
import { replayPair } from "../../helpers/replay";
import { readdirSync, readFileSync } from "node:fs";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Synthetic data only.
const STUDIO = "11111111-1111-4111-8111-111111111111";
type Row = { id: string; recipient: string; state: string; error_code: string | null; provider_id: string | null };
const h = vi.hoisted(() => ({
  admin: true, wording: "2027-02-01", took: true, exempt: false, broken: false, stopped: false, setting: null as null | Record<string, unknown>, rows: [] as unknown[], event: "delivered" as string | null,
  rpcs: [] as { name: string; args: Record<string, unknown> }[], sent: [] as { to: string; text: string }[], logs: [] as unknown[], queue: "queued", record: "recorded",
}));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock("@/lib/admin", () => ({ isAdmin: () => h.admin, parseAdminEmails: () => [] }));
vi.mock("@/lib/audit/admin-actions", () => ({ logAdminAction: async (e: unknown) => { h.logs.push(e); } }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://hone.care" }));
vi.mock("@/lib/billing/platform-fee-copy", async (actual) => ({ ...(await actual<object>()), get PLATFORM_FEE_WORDING_VERSION() { return h.wording; } }));
vi.mock("@/lib/email/client", () => ({
  FROM_ADDRESS: "Hone <hello@example.test>",
  resend: { emails: { get: async () => (h.event ? { data: { last_event: h.event }, error: null } : { data: null, error: { name: "restricted_api_key" } }) } },
  getResendTransport: () => ({ emails: { send: async (m: { to: string; text: string }) => { h.sent.push(m); return { data: { id: "re_" + h.sent.length }, error: null }; } } }),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: "op-1", email: "operator@example.test" } } }) } }) }));
// The database of 0597 and 0669 in memory. The real one is proved in tests/db/platform-fee-notice-0669.db.test.ts.
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => {
    const rows = h.rows as Row[];
    const owners = [["u-1", "Ana@Studio.ca"], ["u-2", "bea@studio.ca"]];
    const commands: Record<string, (a: Record<string, never>) => unknown> = {
      studio_took_card_payment: () => h.took,
      queue_platform_fee_notice: ({ p_messages }) => {
        if (h.queue !== "queued") return { status: h.queue };
        for (const { to, ...payload } of p_messages as { to: string }[]) if (!rows.some((r) => r.recipient === to && !["failed", "bounced"].includes(r.state))) rows.push({ id: "m-" + (rows.length + 1), recipient: to, state: "pending", error_code: null, provider_id: null, payload: { to, ...payload } } as Row);
        return { status: "queued", messages: rows.map(({ id, state }) => ({ id, state })) };
      },
      record_platform_fee_notice: () => ({ status: h.record, told_on: "2027-02-01" }),
      claim_studio_message: ({ p_message }) => {
        const row = rows.find((r) => r.id === p_message && r.state === "pending") as (Row & { payload: object }) | undefined;
        if (row) row.state = "sending";
        return row ? { id: row.id, lease: "lease", payload: row.payload } : null;
      },
      finish_studio_message: ({ p_message, p_outcome, p_provider_id }) => { Object.assign(rows.find((r) => r.id === p_message)!, { state: p_outcome, provider_id: p_provider_id }); return p_outcome; },
      record_terms_notice_delivery: ({ p_message, p_state }) => { Object.assign(rows.find((r) => r.id === p_message)!, { state: p_state }); return true; },
    };
    const tables: Record<string, () => unknown> = {
      studio_platform_fee_settings: () => h.setting, studio_platform_fee_exemptions: () => (h.exempt ? { exempt: true } : null),
      studio_platform_fee_stops: () => (h.stopped ? { id: "stop" } : null), studios: () => ({ name: "Studio One" }), studio_payment_jurisdictions: () => ({ payment_currency: "cad" }),
      practitioners: () => owners.map(([user_id]) => ({ user_id })), hone_studio_messages: () => rows.map((r) => ({ ...r })),
    };
    return {
      auth: { admin: { getUserById: async (id: string) => ({ data: { user: { email: owners.find(([user]) => user === id)![1], email_confirmed_at: "2026-01-01" } }, error: null }) } },
      rpc: async (name: string, args: Record<string, unknown>) => { h.rpcs.push({ name, args }); return { data: commands[name](args as never), error: null }; },
      from: (table: string) => {
        const answer = async () => (h.broken && table === "hone_studio_messages" ? { data: null, error: { code: "42703" } } : { data: tables[table](), error: null });
        const q: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => answer().then(ok), maybeSingle: answer };
        for (const m of ["select", "eq", "not", "order", "limit"]) q[m] = () => q;
        return q;
      },
    };
  },
}));

import { loadFeeNotice } from "@/lib/admin/platform-fee-notice";
import { recordPlatformFeeNoticeAction, sendPlatformFeeNoticeAction } from "@/app/admin/studios/[id]/platform-fee-notice-actions";
import { PlatformFeeNotice } from "@/app/admin/studios/[id]/platform-fee-notice";
import { PlatformFeeNoticeControl } from "@/app/admin/studios/[id]/platform-fee-notice-control";
import { createAdminClient } from "@/lib/supabase/admin-server";

const DAY = "March 4, 2027";
const input = { studioId: STUDIO, owners: "ana@studio.ca, bea@studio.ca", earliestDay: DAY, name: "Studio One" };
async function settle<T>(work: Promise<T>): Promise<T> {
  let open = true;
  const done = work.finally(() => { open = false; });
  done.catch(() => undefined);
  while (open) await vi.advanceTimersByTimeAsync(100);
  return done;
}
const send = (over: Partial<typeof input> = {}) => settle(sendPlatformFeeNoticeAction({ ...input, ...over }));
const read = () => loadFeeNotice(createAdminClient() as never, STUDIO);
const wrote = () => h.rpcs.filter((r) => r.name !== "studio_took_card_payment").map((r) => r.name);

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: ReturnType<typeof createRoot> | null = null;
beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2027-02-01T23:30:00Z") });
  vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("HONE_PLATFORM_FEE", "on");
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  Object.assign(h, { admin: true, wording: "2027-02-01", took: true, exempt: false, broken: false, stopped: false, setting: null, rows: [], event: "delivered", rpcs: [], sent: [], logs: [], queue: "queued", record: "recorded" });
});
afterEach(async () => { await act(async () => root?.unmount()); root = null; document.body.replaceChildren(); vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("sending", () => {
  it("emails every active owner once, says the rate and a day 31 days away, and a second press sends nothing", async () => {
    expect(await send()).toEqual({ status: "done", tally: { sent: 2, failed: 0, uncertain: 0, pending: 0, untouched: 0 } });
    expect(h.sent.map((m) => m.to)).toEqual(["ana@studio.ca", "bea@studio.ca"]);
    for (const words of ["Studio One", "0.5%", "Not before " + DAY, "$0.50 CAD", "https://hone.care/settings/payments", "the fee does not start"]) expect(h.sent[0].text).toContain(words);
    expect(h.rpcs.find((r) => r.name === "queue_platform_fee_notice")!.args).toMatchObject({ p_studio: STUDIO, p_fee_bps: 50, p_wording: "2027-02-01", p_actor: "op-1" });
    expect(await send()).toEqual({ status: "nothing_new" });
    expect(h.sent).toHaveLength(2);
  });
  it("sends nothing while the words are a draft, on a copy of the site, or after something on the page changed", async () => {
    h.wording = "draft-2026-12-25";
    expect(await send()).toEqual({ status: "stopped", stop: "draft" });
    h.wording = "2027-02-01";
    vi.stubEnv("HONE_PLATFORM_FEE", "");
    expect(await send()).toEqual({ status: "stopped", stop: "fee_off" });
    vi.stubEnv("HONE_PLATFORM_FEE", "on");
    vi.stubEnv("VERCEL_ENV", "preview");
    expect(await send()).toEqual({ status: "stopped", stop: "preview" });
    expect(await recordPlatformFeeNoticeAction({ studioId: STUDIO })).toEqual({ status: "wrong_place" });
    vi.stubEnv("VERCEL_ENV", "production");
    expect(await send({ owners: "ana@studio.ca" })).toEqual({ status: "changed" });
    expect(await send({ earliestDay: "March 3, 2027" })).toEqual({ status: "changed" });
    expect(await send({ name: "Studio" })).toEqual({ status: "name" });
    expect(wrote()).toEqual([]);
  });
  it.each([undefined, "", "off", "true", "ON"])("while HONE_PLATFORM_FEE is %s nothing is sent, saved or offered", async (value) => {
    vi.stubEnv("HONE_PLATFORM_FEE", value);
    expect(await send()).toEqual({ status: "stopped", stop: "fee_off" });
    const answer = await read();
    if (answer.state !== "ok") throw new Error(answer.state);
    expect(renderToStaticMarkup(createElement(PlatformFeeNotice, { studioId: STUDIO, notice: answer.notice }))).not.toContain("<button");
    expect([h.sent, wrote()]).toEqual([[], []]);
  });
  it("only Admin has it: no page or job outside Admin reaches it", () => {
    const files = ["app", "components", "lib"].flatMap((top) => readdirSync(top, { recursive: true, encoding: "utf8" }).map((name) => top + "/" + name)).filter((name) => /\.tsx?$/.test(name));
    const using = files.filter((name) => /platform-fee-notice|queue_platform_fee_notice/.test(readFileSync(name, "utf8")));
    expect(using.length).toBeGreaterThan(2);
    expect(using.filter((name) => !/^(app\/admin\/|lib\/admin\/platform-fee-notice\.ts$|lib\/email\/)/.test(name))).toEqual([]);
  });
  it("is not needed without a card payment, for an exempt studio, once the fee is on, or once the owners were told", async () => {
    for (const over of [{ took: false }, { exempt: true }, { setting: { enabled: true } }, { setting: { enabled: false, fee_bps: 50, wording_version: "2027-02-01", owner_told_on: "2027-01-01" } }]) {
      Object.assign(h, { took: true, exempt: false, setting: null }, over);
      expect(await send(), JSON.stringify(over)).toEqual({ status: "not_needed" });
    }
    expect(wrote()).toEqual([]);
  });
  it("sends nothing when the database refuses or cannot be read, and only an operator may ask", async () => {
    h.queue = "refused_region";
    expect(await send()).toEqual({ status: "failed" });
    h.broken = true;
    expect(await send()).toEqual({ status: "failed" });
    h.admin = false;
    await expect(send()).rejects.toThrow("Not authorized.");
    await expect(recordPlatformFeeNoticeAction({ studioId: STUDIO })).rejects.toThrow("Not authorized.");
    expect(h.sent).toEqual([]);
  });
});

describe("recording the day", () => {
  const record = (lookedUp = false) => settle(recordPlatformFeeNoticeAction({ studioId: STUDIO, lookedUp }));
  it("asks the provider first; a bounce records nothing", async () => {
    await send();
    h.event = "bounced";
    expect(await record()).toEqual({ status: "bounced" });
    expect(wrote()).not.toContain("record_platform_fee_notice");
  });
  it.each(["sent", "delivery_delayed"])("an email the provider calls %s records nothing, also when an operator says it was delivered", async (event) => {
    await send();
    h.event = event;
    expect(await record(true)).toEqual({ status: "waiting" });
    expect(wrote()).not.toContain("record_platform_fee_notice");
  });
  it("records after a delivery; without an answer of the provider only once an operator looked there", async () => {
    await send();
    h.event = null;
    expect(await record()).toEqual({ status: "unread" });
    expect(wrote()).not.toContain("record_platform_fee_notice");
    expect(await record(true)).toEqual({ status: "recorded" });
    expect(h.rpcs.at(-1)!.args).toMatchObject({ p_looked_up: true });
    h.event = "delivered";
    expect(await record(true)).toEqual({ status: "recorded" });
    expect(h.rpcs.at(-1)!.args).toMatchObject({ p_looked_up: false });
    h.record = "not_all";
    expect(await record()).toEqual({ status: "not_all" });
  });
});

describe("what an operator sees", () => {
  const page = async () => {
    const answer = await read();
    if (answer.state !== "ok") throw new Error(answer.state);
    return renderToStaticMarkup(createElement(PlatformFeeNotice, { studioId: STUDIO, notice: answer.notice }));
  };
  it("the email and the button; with draft words no button; afterwards the two days", async () => {
    expect(await page()).toContain("Email the owners");
    h.wording = "draft-2026-12-25";
    expect(await page()).toContain("still a draft");
    expect(await page()).not.toContain("Email the owners");
    h.wording = "2027-02-01";
    h.setting = { enabled: false, fee_bps: 50, wording_version: "2027-02-01", owner_told_on: "2027-02-01" };
    expect(await page()).toContain("told on February 1, 2027. The fee can start on " + DAY);
  });
  it("after a bounce it offers to send again, only to that owner", async () => {
    await send();
    expect(await page()).not.toMatch(/Send it again|Email the owners/);
    (h.rows[1] as Row).state = "bounced";
    expect(await page()).toContain("Send it again");
    expect(await send()).toMatchObject({ status: "done", tally: { sent: 1 } });
    expect(h.sent.map((m) => m.to)).toEqual(["ana@studio.ca", "bea@studio.ca", "bea@studio.ca"]);
  });
  it("another rate and an earlier stop are named", async () => {
    expect(await page()).not.toMatch(/prepared at|stopped the fee/);
    Object.assign(h, { stopped: true, setting: { enabled: false, fee_bps: 25, wording_version: "2027-02-01", owner_told_on: null } });
    const text = await page();
    expect(text).toContain("prepared at 0.25% now. Sending this email changes that to 0.5%");
    expect(text).toContain("Hone stopped the fee for this studio before");
  });
  it("a day for another wording does not count", async () => {
    h.setting = { enabled: false, fee_bps: 50, wording_version: "2026-01-01", owner_told_on: "2027-01-01" };
    expect(await read()).toMatchObject({ state: "ok", notice: { toldOn: null } });
  });
  it("the dialog asks for the studio's name and says what happened", async () => {
    vi.useRealTimers();
    const host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    await act(async () => root!.render(createElement(PlatformFeeNoticeControl, { studioId: STUDIO, studioName: "Studio One", owners: input.owners, toSend: input.owners, again: false, earliestDay: "another day", canRecord: false })));
    const press = (text: string) => act(async () => { [...document.querySelectorAll("button")].find((b) => b.textContent === text)!.click(); });
    await press("Email the owners");
    expect(document.body.textContent).toContain("ana@studio.ca, bea@studio.ca");
    await press("Send the email");
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Nothing was sent");
    expect(h.sent).toEqual([]);
  });
});

it("[seed 6730] two operators queue one notice per owner and finish both leases", async () => {
  const outcomes = await settle(replayPair(() => sendPlatformFeeNoticeAction({ ...input })));
  expect(outcomes.some(result => result.status === "done")).toBe(true);
  expect(h.sent.map(message => message.to).sort()).toEqual(["ana@studio.ca", "bea@studio.ca"]);
  expect((h.rows as Row[]).map(row => row.state)).toEqual(["sent", "sent"]);
});

it("[seed 6731] observing the same deliveries cannot create another notice", async () => {
  await send();
  h.event = "delivered";
  const outcomes = await settle(replayPair(() => recordPlatformFeeNoticeAction({ studioId: STUDIO, lookedUp: false })));
  expect(outcomes.map(result => result.status)).toEqual(["recorded", "recorded"]);
  expect(h.sent).toHaveLength(2);
  expect((h.rows as Row[]).map(row => row.state)).toEqual(["delivered", "delivered"]);
});
