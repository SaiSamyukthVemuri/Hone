import { beforeEach, expect, it, vi } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { replayPair } from "../../helpers/replay";
import { findCalendarsByDescriptionToken } from "@/lib/google-calendar/oauth";
import { googleFetch } from "@/lib/google-calendar/google-transport";
import { beginDedicatedProvisioningAttempt, releaseRefusedCalendarAttempt, setDestinationMode } from "@/lib/google-calendar/connection";

vi.mock("@/lib/google-calendar/google-transport", () => ({ googleFetch: vi.fn() }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => db }));
const token = "g".repeat(32);
const item = { id: "cal", description: `[hone-provisioning-attempt:${token}]` };
let row: Record<string, unknown>;
let writes: number;
const db = createClient("https://example.test", "synthetic", {
  auth: { persistSession: false, autoRefreshToken: false },
  global: { fetch: async (url, init) => {
    const { pathname, searchParams } = new URL(String(url));
    expect(pathname).toBe("/rest/v1/calendar_connections");
    const matches = [...searchParams].every(([key, filter]) =>
      key === "select" || (filter === "is.null" ? row[key] == null : filter === "eq." + row[key]));
    if (matches && init?.method === "PATCH") {
      Object.assign(row, JSON.parse(String(init.body)));
      writes++;
    }
    return Response.json(matches ? [row] : []);
  } },
});

beforeEach(() => {
  vi.mocked(googleFetch).mockReset();
  row = { id: "c", practitioner_id: "p", studio_id: "s", connection_status: "connected", destination_mode: null };
  writes = 0;
});

it("[seed 6806] one destination mode wins and a stale release cannot clear a later claim", async () => {
  const pair = await replayPair(() => setDestinationMode("s", "p", "dedicated_app_created"));
  expect(pair.every(r => r.ok)).toBe(true);
  expect(writes).toBe(1);
  let index = 0;
  const claims = await replayPair(() => beginDedicatedProvisioningAttempt("s", "p", token + index++));
  expect(claims.filter(r => r.ok)).toHaveLength(1);
  const winner = row.destination_provisioning_attempt_token as string;
  expect(await releaseRefusedCalendarAttempt("s", "p", winner)).toBe(true);
  expect((await beginDedicatedProvisioningAttempt("s", "p", token)).ok).toBe(true);
  expect(await releaseRefusedCalendarAttempt("s", "p", winner)).toBe(false);
  expect(row.destination_provisioning_attempt_token).toBe(token);
  expect(writes).toBe(4);
});

it("[seed 6807] two different choices cannot both overwrite an unset mode", async () => {
  let first = true;
  const results = await replayPair(() => {
    const mode = first ? "existing_owned" : "dedicated_app_created";
    first = false;
    return setDestinationMode("s", "p", mode);
  });
  expect(results.filter(result => result.ok)).toHaveLength(1);
  expect(writes).toBe(1);
  expect(row.destination_mode).toBe(results[0].ok ? "existing_owned" : "dedicated_app_created");
});

it("[seed 6808] list reconciliation includes later pages and detects two distinct matches", async () => {
  vi.mocked(googleFetch)
    .mockResolvedValueOnce(Response.json({ items: [item], nextPageToken: "a+b" }))
    .mockResolvedValueOnce(Response.json({ items: [item, { ...item, id: "other" }] }));
  expect(await findCalendarsByDescriptionToken("access", token)).toEqual({ ok: true, calendarIds: ["cal", "other"] });
  expect(new URL(String(vi.mocked(googleFetch).mock.calls[1][0])).searchParams.get("pageToken")).toBe("a+b");
});

it("[seed 6809] repeated page tokens are never treated as proof of absence", async () => {
  vi.mocked(googleFetch).mockImplementation(async () => Response.json({ items: [], nextPageToken: "same" }));
  expect(await findCalendarsByDescriptionToken("access", token)).toMatchObject({ ok: false });
  expect(googleFetch).toHaveBeenCalledTimes(2);
});
