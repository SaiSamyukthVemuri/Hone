import { createClient } from "@supabase/supabase-js";
import { beforeEach, expect, it, vi } from "vitest";
import {
  archiveClientAction, deleteClientPricingAction, removeClientTagAction, unarchiveClientAction, updateClientAction,
} from "@/app/(app)/clients/[id]/actions";
import { baselineFromRow } from "@/lib/clients/profile-baseline";
import { replayPair } from "@/tests/helpers/replay";

const audit = vi.fn().mockResolvedValue({ error: null });
const redirect = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => redirect(url) }));
vi.mock("@/lib/audit/governed-writes", () => ({ recordClientArchiveAudit: (input: unknown) => audit(input) }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({ practitioner: { id: "actor", role: "owner" }, studio: { id: "studio" } }),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => db }));

type Row = Record<string, unknown>;
let tables: Record<string, Row[]>;
let changes: number;
const db = createClient("https://db.example.test", "synthetic", {
  global: { fetch: async (request, init) => {
    const { pathname, searchParams } = new URL(String(request));
    const name = pathname.split("/").at(-1)!;
    const body = init?.body && JSON.parse(String(init.body));
    if (name === "update_client_profile_if_unchanged") {
      const row = tables.clients[0];
      if (!Object.entries(body.p_expected).every(([key, value]) => row[key] === value)) return Response.json(null);
      Object.assign(row, body.p_patch);
      changes++;
      return Response.json(row.id);
    }
    const matches = tables[name].filter(row => Array.from(searchParams).every(([key, filter]) => {
      if (key === "select") return true;
      if (filter === "is.null") return row[key] === null;
      if (filter === "not.is.null") return row[key] !== null;
      return filter === `eq.${row[key]}`;
    }));
    if (init?.method === "PATCH") {
      for (const row of matches) Object.assign(row, body);
      changes += matches.length;
    }
    if (init?.method === "DELETE") {
      tables[name] = tables[name].filter(row => !matches.includes(row));
      changes += matches.length;
    }
    if (searchParams.has("select")) return Response.json(matches);
    const counted = new Headers(init?.headers).get("prefer")?.includes("count=exact");
    return new Response(null, { status: 204, headers: counted ? { "content-range": `*/${matches.length}` } : {} });
  } },
});

beforeEach(() => {
  vi.clearAllMocks();
  changes = 0;
  tables = {
    clients: [{ id: "client", studio_id: "studio", archived_at: null, allergies: null }],
    client_pricing: [{ id: "price", studio_id: "studio", client_id: "client" }],
    client_tags: [{ id: "tag", studio_id: "studio", client_id: "client", deleted_at: null }],
  };
});

function form(fields: Record<string, string> = {}) {
  const fd = new FormData();
  fd.set("client_id", "client");
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}

it.each(["archive", "unarchive"])("records exactly one audit for a concurrent %s", async change => {
  const client = tables.clients[0];
  const archive = change === "archive";
  if (!archive) client.archived_at = "2026-03-10T12:00:00.000Z";
  const invoke = async () => {
    if (archive) await archiveClientAction(form());
    else await unarchiveClientAction(form());
  };
  await replayPair(invoke);
  expect(changes).toBe(1);
  expect(client.archived_at).toEqual(archive ? expect.any(String) : null);
  expect(audit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ change, clientId: "client" }));
  expect(redirect).toHaveBeenCalledTimes(2);
});

it("accepts a replay of a profile edit when all intended values are already stored", async () => {
  const fields = { baseline: JSON.stringify(baselineFromRow(tables.clients[0])), allergies: "latex", saved_inline: "1" };
  const results = await replayPair(() => updateClientAction(form(fields)));
  expect(changes).toBe(1);
  expect(tables.clients[0].allergies).toBe("latex");
  for (const result of results) expect(result).toEqual({ ok: true, redirectTo: "/clients/client" });
});

it("keeps a genuine edit conflict when only some of the attempted fields match", async () => {
  const baseline = JSON.stringify(baselineFromRow(tables.clients[0]));
  Object.assign(tables.clients[0], { allergies: "latex", address: "another address" });
  const result = await updateClientAction(form({ baseline, allergies: "latex", address: "my address", saved_inline: "1" }));
  expect(changes).toBe(0);
  expect(result).toMatchObject({
    ok: false,
    conflicts: expect.arrayContaining([expect.objectContaining({ key: "address", current: "another address" })]),
  });
});

it("deletes the custom price once", async () => {
  await replayPair(() => deleteClientPricingAction(form({ id: "price" })));
  expect(tables.client_pricing).toEqual([]);
  expect(changes).toBe(1);
});

it("removes the tag once", async () => {
  const results = await replayPair(() => removeClientTagAction(form({ tag_id: "tag" })));
  expect(results).toEqual([{ ok: true }, { ok: true }]);
  expect(tables.client_tags[0]).toMatchObject({ deleted_at: expect.any(String), deleted_by: "actor" });
  expect(changes).toBe(1);
});
