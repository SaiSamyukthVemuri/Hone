import { AsyncLocalStorage } from "node:async_hooks";
import { sendPortalLinkAction } from "@/app/(app)/clients/[id]/portal-link-actions";
import { requestPortalMagicLinkAction } from "@/app/portal/login/actions";
import { requestReplacementPortalLink, verifyPortalMagicLinkAction } from "@/app/portal/verify/[token]/actions";
import { hashToken } from "@/lib/portal/tokens";
import { createClient } from "@supabase/supabase-js";
import { beforeEach, expect, it, vi } from "vitest";
import { revalidatePath } from "next/cache";
import { replayPair } from "../../helpers/replay";
import { createPortalMessageAction, archivePortalMessageAction, markPortalReplySeenAction } from "@/app/(app)/clients/[id]/portal-messages-actions";
import { createPortalMessageReplyAction, markPortalMessageReviewedAction } from "@/app/portal/portal-message-actions";
import { addClientPinnedNoteAction } from "@/app/(app)/clients/[id]/pinned-notes-actions";
import { addClientPricingAction, addClientTagAction } from "@/app/(app)/clients/[id]/actions";
import { createClientAction } from "@/app/(app)/clients/new/actions";
import { createClientForCalendarBookingAction } from "@/app/(app)/calendar/actions";
import { createTreatmentPlanAction, createTreatmentPlanStageAction } from "@/app/(app)/clients/[id]/treatment-plans-actions";
import { createServiceAction } from "@/app/(app)/settings/services/actions";
import { createConsentTemplateAction, updateConsentTemplateAction } from "@/app/(app)/settings/consent/actions";
import {
  addDisinfectantRecordAction, addExposureIncidentRecordAction, addSterileItemRecordAction,
} from "@/app/(app)/records/actions";

const studio = { id: "studio", name: "Synthetic", slug: "demo", owner_email: "owner@example.test" };
const practitioner = { id: "author", active: true, role: "owner", email: studio.owner_email };
const send = vi.fn(async () => ({ ok: true }));
const capture = vi.fn();
const access = vi.fn();
const session = vi.fn();
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/portal/login-timing", () => ({ waitUntilMinimumElapsed: async () => {} }));
vi.mock("@/lib/portal/access-events", () => ({ logPortalAccessEvent: () => access() }));
vi.mock("@/lib/portal/queries", () => ({
  findActiveClientsForPortalLogin: async () => [{ clientId: "client", studioId: studio.id }],
}));
vi.mock("next/server", () => ({ after: (fn: () => void) => fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(url); } }));
vi.mock("@/lib/analytics/server", () => ({ captureServerEvent: () => capture() }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://example.test" }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => request.getStore()?.db ?? db }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => request.getStore()?.db ?? db }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: async () => request.getStore() ?? { studio, practitioner } }));
vi.mock("@/lib/portal/session", () => ({ createPortalSession: () => session(), getCurrentPortalSession: async () => ({ clientId: "client", studioId: studio.id }) }));
vi.mock("@/lib/portal/portal-access-gate", () => ({ studioPortalAccess: async () => ({ allowed: true }) }));
vi.mock("@/lib/rate-limit/public", () => ({
  limitPractitionerClientEmail: async () => ({ allowed: true }),
  limitPortalMagicLink: async () => ({ allowed: true }),
  limitPortalLinkIp: async () => ({ allowed: true }),
  limitPortalLinkRecipient: async () => ({ allowed: true }),
}));
vi.mock("@/lib/email/send-appointment", () => ({ sendEmailSafely: () => send(), postcareContactEmail: () => studio.owner_email }));

type Row = Record<string, unknown>;
let tables: Record<string, Row[]>;
let refuseInsert = false;
let updates = 0;

// Model PostgreSQL's UUID default and atomic primary-key check at the PostgREST boundary.
const databaseClient = (interrupt?: "before" | "after") => createClient("https://example.test", "synthetic", {
  auth: { persistSession: false, autoRefreshToken: false },
  global: { fetch: async (url, init) => {
    const { pathname, searchParams } = new URL(String(url));
    const table = pathname.split("/").at(-1)!;
    const rows = tables[table] ?? [];
    const select = searchParams.get("select");
    const project = (row: Row) => select ? Object.fromEntries(select.split(",").map(key => [key.trim(), row[key.trim()]])) : row;
    const body = init?.body && JSON.parse(String(init.body));
    if (init?.method === "POST") {
      if (interrupt === "before") throw new Error("Synthetic outage before commit");
      tables[table] = rows;
      if (Array.isArray(body)) {
        rows.push(...body.map(row => ({ id: crypto.randomUUID(), ...row })));
        return new Response(null, { status: 201 });
      }
      const row = { id: crypto.randomUUID(), ...body };
      if (refuseInsert || rows.some(r => r.id === row.id)) {
        return Response.json({ code: "23505", message: "unique constraint" }, { status: 409 });
      }
      rows.push(row);
      if (interrupt === "after") throw new Error("Synthetic loss of the committed response");
      return select ? Response.json(project(row)) : new Response(null, { status: 201 });
    }
    const matches = rows.filter(row => Array.from(searchParams).every(([key, filter]) =>
      filter === "is.null" ? row[key] == null : !filter.startsWith("eq.") || String(row[key]) === filter.slice(3)));
    if (init?.method === "PATCH") {
      updates += matches.length;
      matches.forEach(row => Object.assign(row, body));
      return select ? Response.json(matches.map(project)) : new Response(null, { status: 204 });
    }
    return Response.json(matches.slice(0, Number(searchParams.get("limit") ?? matches.length)).map(project));
  } },
});

const db = databaseClient();
const request = new AsyncLocalStorage<{ db: typeof db; studio: typeof studio; practitioner: typeof practitioner }>();
function device(studioId = studio.id, actor = practitioner.id) {
  return { db: databaseClient(), studio: { ...studio, id: studioId }, practitioner: { ...practitioner, id: actor } };
}

beforeEach(() => {
  vi.clearAllMocks();
  refuseInsert = false;
  updates = 0;
  tables = {
    studios: [studio],
    treatment_plans: [{ id: "plan", studio_id: studio.id, client_id: "client", status: "active" }],
    clients: [{ id: "client", studio_id: studio.id, email: "client@example.test", normalized_email: "client@example.test" }],
    client_portal_message_replies: [{ id: "reply", studio_id: studio.id, client_id: "client" }],
    client_portal_messages: [{ id: "parent", studio_id: studio.id, client_id: "client", status: "published" }],
  };
});

async function createClientAndFollowRedirect(fd: FormData) {
  try {
    const result = await createClientAction(fd);
    if (result) return result;
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("/clients/")) return { ok: true as const, redirect: error.message };
    throw error;
  }
  throw new Error("Missing redirect");
}

const cases = [
  ["portal message", createPortalMessageAction, "client_portal_messages", { client_id: "client", subject: "Hello", body: "Test" }, 1],
  ["portal reply", createPortalMessageReplyAction, "client_portal_message_replies", { message_id: "parent", body: "Test" }, 1],
  ["pinned note", addClientPinnedNoteAction, "client_pinned_notes", { client_id: "client", text: "Test" }, 0],
  ["client price", addClientPricingAction, "client_pricing", { client_id: "client", service_name: "Test", price: "30" }, 0],
  ["client tag", addClientTagAction, "client_tags", { client_id: "client", label: "Test" }, 0],
  ["new client", createClientAndFollowRedirect, "clients", { name: "Test" }, 0],
  ["calendar client", createClientForCalendarBookingAction, "clients", { name: "Test" }, 0],
  ["consent draft", createConsentTemplateAction, "consent_form_templates", { title: "Test", body: "Test" }, 0],
  ["treatment plan", createTreatmentPlanAction, "treatment_plans", { client_id: "client", name: "Test" }, 0],
  ["plan stage", createTreatmentPlanStageAction, "treatment_plan_stages", {
    client_id: "client", plan_id: "plan", how_often_unit: "weekly", visit_length_minutes: "30",
    stage_length_value: "2", stage_length_unit: "months",
  }, 0],
  ["service", createServiceAction, "services", { name: "Test", default_duration_minutes: "30" }, 0],
  ["sterile item", addSterileItemRecordAction, "record_keeping_sterile_items", { date_purchased: "2026-10-01", item_description: "Test" }, 0],
  ["disinfectant", addDisinfectantRecordAction, "record_keeping_disinfectants", { date_prepared: "2026-10-01", disinfectant_name: "Test" }, 0],
  ["incident", addExposureIncidentRecordAction, "record_keeping_exposure_incidents", { incident_date: "2026-10-01", exposed_person_full_name: "Test" }, 0],
] as const;

function form(fields: Record<string, string>, submissionId: string) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  fd.set("submission_id", submissionId);
  return fd;
}

it.each(cases)("%s creates once across an overlap and later retry, then allows a fresh intent", async (label, action, table, fields, emails) => {
  const id = crypto.randomUUID();
  const before = tables[table]?.length ?? 0;
  const invoke = () => action(form(fields, id));
  const results = await replayPair(invoke);
  expect(tables[table]).toHaveLength(before + 1);
  expect(send).toHaveBeenCalledTimes(emails);
  for (const result of [...results, await invoke()]) {
    expect(result).toMatchObject({ ok: true });
    const identity = { ...result } as Record<string, unknown>;
    delete identity.emailSent;
    expect(results[0]).toMatchObject(identity);
  }
  expect(tables[table]).toHaveLength(before + 1);
  expect(send).toHaveBeenCalledTimes(emails);
  if (label === "treatment plan") expect(tables.treatment_plan_stages).toHaveLength(3);
  if (label === "new client") expect(capture).toHaveBeenCalledOnce();
  expect(await action(form(fields, crypto.randomUUID()))).toMatchObject({ ok: true });
  expect(tables[table]).toHaveLength(before + 2);
  expect(send).toHaveBeenCalledTimes(emails * 2);
});

it("does not mistake an unrelated unique conflict for a successful submission", async () => {
  refuseInsert = true;
  const result = await createPortalMessageReplyAction(form({ message_id: "parent", body: "Test" }, crypto.randomUUID()));
  expect(result.ok).toBe(false);
  expect(send).not.toHaveBeenCalled();
});

it.each([
  ["archive", archivePortalMessageAction, "client_portal_messages", "archived_at"],
  ["review", markPortalMessageReviewedAction, "client_portal_messages", "client_reviewed_at"],
  ["seen", markPortalReplySeenAction, "client_portal_message_replies", "practitioner_seen_at"],
] as const)("portal %s stamps only the first transition", async (_label, action, table, column) => {
  const keys = { client_id: "client", message_id: "parent", reply_id: "reply" };
  const invoke = async () => { await action(form(keys, "same")); };
  await replayPair(invoke);
  expect(tables[table][0][column]).toEqual(expect.any(String));
  await invoke();
  expect(updates).toBe(1);
});

const token = "z".repeat(43);
const link = {
  id: "original", token_hash: hashToken(token), studio_id: studio.id, client_id: "client",
  email_normalized: "client@example.test", expires_at: "2099-01-01T00:00:00Z",
};

it.each([
  ["login", requestPortalMagicLinkAction],
  ["staff", sendPortalLinkAction],
  ["recovery", (fd: FormData) => requestReplacementPortalLink("ready", fd)],
] as const)("%s creates one fresh link and sends one email on replay", async (label, action) => {
  tables.client_portal_magic_links = [{ ...link }];
  const id = crypto.randomUUID();
  const invoke = async (nonce = id) => {
    const fd = form({ email: link.email_normalized, token, client_id: "client" }, nonce);
    return await action(fd);
  };
  const pair = await replayPair(invoke);
  expect(tables.client_portal_magic_links).toHaveLength(2);
  expect(send).toHaveBeenCalledOnce();
  if (label === "staff") {
    expect(pair).toContainEqual({ ok: true });
    expect(access).toHaveBeenCalledOnce();
  } else {
    expect(pair[0]).toEqual(pair[1]);
  }
  await invoke();
  expect(send).toHaveBeenCalledOnce();
  await invoke(crypto.randomUUID());
  expect(send).toHaveBeenCalledTimes(2);
  expect(tables.client_portal_magic_links).toHaveLength(3);
  expect(tables.client_portal_magic_links[1].token_hash).not.toBe(tables.client_portal_magic_links[2].token_hash);
});

it("consumes a single-use portal link once", async () => {
  tables.client_portal_magic_links = [{ ...link }];
  const results = await replayPair(async () => {
    try {
      await verifyPortalMagicLinkAction(form({ token }, "same"));
    } catch (error) {
      if (error instanceof Error) return error.message;
      throw error;
    }
  });
  expect(results.sort()).toEqual(["/portal", `/portal/verify/${token}`]);
  expect(session).toHaveBeenCalledOnce();
  expect(access).toHaveBeenCalledOnce();
});

const conflicts = {
  "portal message": { seed: 4101, change: { body: "Changed message" } },
  "portal reply": { seed: 4102, change: { body: "Changed reply" } },
  "pinned note": { seed: 4103, change: { text: "Changed note" } },
  "client price": { seed: 4104, change: { price: "35" } },
  "client tag": { seed: 4105, change: { label: "Changed label" } },
  "new client": { seed: 4106, change: { name: "Changed client" } },
  "calendar client": { seed: 4107, change: { phone: "5551234567" } },
  "consent draft": { seed: 4108, change: { body: "Changed consent" } },
  "treatment plan": { seed: 4109, change: { suggested_visit_count: "23" } },
  "plan stage": { seed: 4110, change: { visit_length_minutes: "45" } },
  "service": { seed: 4111, change: { default_duration_minutes: "45" } },
  "sterile item": { seed: 4112, change: { item_description: "Changed item" } },
  "disinfectant": { seed: 4113, change: { concentration: "20%" } },
  "incident": { seed: 4114, change: { action_taken: "Changed action" } },
} as const;

it.each(cases.map(([label, action, table, fields, emails]) => ({
  ...conflicts[label], label, action, table, fields, emails,
})))("[seed $seed] $label rejects a different payload under a committed key", async ({ seed, action, table, fields, emails, change }) => {
  const id = `00000000-0000-4000-8000-${String(seed).padStart(12, "0")}`;
  const before = tables[table]?.length ?? 0;
  const first = await action(form(fields, id));
  expect(first).toMatchObject({ ok: true });
  const committed = structuredClone(tables);
  const conflict = await action(form({ ...fields, ...change }, id));
  expect(tables[table]).toHaveLength(before + 1);
  expect(conflict).toMatchObject({ ok: false, error: expect.stringContaining("already used") });
  expect(tables).toEqual(committed);
  expect(send).toHaveBeenCalledTimes(emails);
  expect(await action(form(fields, id))).toMatchObject({ ok: true });
  expect(tables).toEqual(committed);
  expect(send).toHaveBeenCalledTimes(emails);
});

it("[seed 4115] concurrent edits with the same key publish only the winning message", async () => {
  const seed = 4115;
  const key = `00000000-0000-4000-8000-${String(seed).padStart(12, "0")}`;
  const sendMessage = (body: string) => createPortalMessageAction(form({ client_id: "client", subject: "Hello", body }, key));
  const bodies = ["First", "Second"];
  let i = 0;
  const results = await replayPair(() => sendMessage(bodies[i++]));
  expect(results.filter(result => result.ok)).toHaveLength(1);
  const winner = results.findIndex(result => result.ok);
  expect(tables.client_portal_messages.slice(1)).toEqual([expect.objectContaining({ body: bodies[winner] })]);
  expect(await sendMessage(bodies[1 - winner])).toMatchObject({ ok: false, error: expect.stringContaining("already used") });
  expect(await sendMessage(bodies[winner])).toMatchObject({ ok: true });
  expect(send).toHaveBeenCalledOnce();
});

it.each(cases.map(([label, action, , fields]) => ({
  seed: conflicts[label].seed + 100, label, action, fields,
})))("[seed $seed] $label refuses a stale keyless form twice without writing or sending", async ({ seed, action, fields }) => {
  const prior = structuredClone(tables);
  const attempts = await replayPair(async () => {
    const fd = form(fields, "");
    fd.delete("submission_id");
    fd.set("$ACTION_ID_" + seed, "");
    return action(fd);
  });
  for (const result of attempts) expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/refresh/i) });
  expect(tables).toEqual(prior);
  expect(send).not.toHaveBeenCalled();
  expect(capture).not.toHaveBeenCalled();
});

it.each(cases)("%s shares one intent across sessions but accepts independent repeats", async (_label, action, table, fields, emails) => {
  const firstDevice = device();
  const secondDevice = device();
  const key = crypto.randomUUID();
  const submit = (client: ReturnType<typeof device>, nonce: string) => request.run(client, async () => action(form(fields, nonce)));
  const before = tables[table]?.length ?? 0;
  let clients = [firstDevice, secondDevice];
  for (const result of await replayPair(() => submit(clients.shift()!, key))) expect(result).toMatchObject({ ok: true });
  expect(tables[table]).toHaveLength(before + 1);
  expect(send).toHaveBeenCalledTimes(emails);
  expect(await submit(device(), key)).toMatchObject({ ok: true });
  expect(tables[table]).toHaveLength(before + 1);
  clients = [firstDevice, secondDevice];
  for (const result of await replayPair(() => submit(clients.shift()!, crypto.randomUUID()))) expect(result).toMatchObject({ ok: true });
  expect(tables[table]).toHaveLength(before + 3);
  expect(send).toHaveBeenCalledTimes(emails * 3);
});

it.each(cases.filter(([label]) => label === "service" || label === "consent draft" || label === "plan stage"))(
  "%s refreshes the page when a retry recovers a committed save",
  async (label, action, table, fields) => {
    const key = crypto.randomUUID();
    const save = (db: ReturnType<typeof databaseClient>) => request.run({ ...device(), db }, async () => action(form(fields, key)));
    expect(await save(databaseClient("after"))).toMatchObject({ ok: false });
    expect(revalidatePath).not.toHaveBeenCalled();
    expect(await save(databaseClient())).toMatchObject({ ok: true });
    const path = label === "service" ? "/settings/services" : label === "consent draft" ? "/settings/consent" : "/clients/client";
    expect(revalidatePath).toHaveBeenCalledExactlyOnceWith(path);
    expect(tables[table]).toHaveLength(1);
  },
);

it("a matching consent edit refreshes the page without advancing the version again", async () => {
  tables.consent_form_templates = [{
    id: "draft", studio_id: studio.id, version: 4, title: "Saved", description: null, body: "Updated", form_type: "general",
  }];
  const fd = form({ id: "draft", expected_version: "3", title: "Saved", body: "Updated" }, crypto.randomUUID());
  expect(await updateConsentTemplateAction(fd)).toEqual({ ok: true, templateId: "draft" });
  expect(revalidatePath).toHaveBeenCalledExactlyOnceWith("/settings/consent");
  expect(updates).toBe(0);
});

it("separates service creation by studio and user even if another device copies a key", async () => {
  const key = crypto.randomUUID();
  const clients = [device(), device("studio", "other-user"), device("other-studio")];
  const submit = (client: ReturnType<typeof device>) => request.run(client, () => createServiceAction(form({
    name: "Synthetic", default_duration_minutes: "30",
  }, key)));
  for (const result of await Promise.all(clients.map(submit))) expect(result).toMatchObject({ ok: true });
  expect(new Set(tables.services.map(row => row.id)).size).toBe(3);
  expect(tables.services.filter(row => row.studio_id === studio.id)).toHaveLength(2);
  for (const result of await Promise.all(clients.map(submit))) expect(result).toMatchObject({ ok: true });
  expect(tables.services).toHaveLength(3);
});

it.each(["before", "after"] as const)("retries a note on a new device after a connection loss %s commit", async interrupt => {
  const key = crypto.randomUUID();
  const submit = (client: ReturnType<typeof device>) => request.run(client, () => addClientPinnedNoteAction(
    form({ client_id: "client", text: "Synthetic note" }, key),
  ));
  expect(await submit({ ...device(), db: databaseClient(interrupt) })).toMatchObject({ ok: false });
  expect(tables.client_pinned_notes ?? []).toHaveLength(interrupt === "before" ? 0 : 1);
  const retry = await submit(device());
  expect(retry).toMatchObject({ ok: true, data: { id: tables.client_pinned_notes[0].id, text: "Synthetic note" } });
  expect(await submit(device())).toEqual(retry);
  expect(tables.client_pinned_notes).toHaveLength(1);
});
