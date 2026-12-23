import { createClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { createIntakeRequestForClient, openIntakeForInlineView } from "@/lib/intake/queries";
import { verifyIntakeToken } from "@/lib/intake/tokens";

vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: vi.fn() }));

// "live" is the indexed look at forms that are not deleted, "all" the look at every form of the client.
type Look = "live" | "all";
type Row = { id: string; studio_id: string; client_id: string; status: string; deleted_at: string | null; created_at: number };

let rows: Row[];
let beforeInsert: ((id: string) => void) | null;
let waiting: Record<Look, (() => void)[]>;
let hold: Record<Look, number>;
let asked: (Look | "add")[];
let afterLook: ((look: Look) => void) | null;
let refusal: string | null;

// Callers can all look before any of them writes: the first `n` answers to each kind of look wait until all are ready.
const holdBoth = (n: number) => { hold = { live: n, all: n }; };
async function together(look: Look) {
  if (hold[look] === 0) return;
  hold[look] -= 1;
  if (hold[look] === 0) return waiting[look].splice(0).forEach((go) => go());
  await new Promise<void>((go) => waiting[look].push(go));
}

// While a page is drawn Next.js answers a repeated GET from memory, unless the request carries a signal.
function whileDrawingAPage(): typeof fetch {
  const remembered = new Map<string, Promise<Response>>();
  return async (request, init) => {
    const { method, url } = new Request(request, init);
    if (method !== "GET" || init?.signal) return table(request, init);
    if (!remembered.has(url)) remembered.set(url, table(request, init));
    return (await remembered.get(url)!).clone();
  };
}

const conflict = () => Response.json({ code: "23505", message: "duplicate key", details: null, hint: null }, { status: 409 });

async function table(request: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const req = new Request(request, init);
  const params = new URL(req.url).searchParams;
  if (req.method === "POST") {
    asked.push("add");
    const body = (await req.json()) as Partial<Row>;
    const id = body.id ?? crypto.randomUUID();
    if (refusal) return Response.json({ code: refusal, message: "refused", details: null, hint: null }, { status: 400 });
    beforeInsert?.(id);
    beforeInsert = null;
    if (rows.some((r) => r.id === id)) return conflict();
    rows.push({ id, studio_id: body.studio_id!, client_id: body.client_id!, status: "in_progress", deleted_at: null, created_at: rows.length });
    return Response.json({ id }, { status: 201 });
  }
  const look: Look = params.get("deleted_at") === "is.null" ? "live" : "all";
  asked.push(look);
  const found = rows
    .filter((r) => `eq.${r.studio_id}` === params.get("studio_id") && `eq.${r.client_id}` === params.get("client_id"))
    .filter((r) => look === "all" || r.deleted_at === null)
    .sort((a, b) => b.created_at - a.created_at)
    .slice(0, Number(params.get("limit") ?? 1000));
  const answer = Response.json(found);
  afterLook?.(look);
  await together(look);
  return answer;
}

const who = { studioId: "studio", clientId: "client", appOrigin: "https://app.test" };
const row = (over: Partial<Row>): Row =>
  ({ id: crypto.randomUUID(), studio_id: "studio", client_id: "client", status: "in_progress", deleted_at: null, created_at: rows.length, ...over });

beforeEach(() => {
  vi.stubEnv("INTAKE_SIGNING_SECRET", "x".repeat(40));
  rows = [];
  beforeInsert = null;
  waiting = { live: [], all: [] };
  holdBoth(0);
  asked = [];
  afterLook = null;
  refusal = null;
  vi.mocked(createAdminClient).mockImplementation(() => createClient("http://test.invalid", "fixture", { global: { fetch: whileDrawingAPage() } }));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("opening a client's intake twice at the same moment", () => {
  it("makes one form, and both callers get it", async () => {
    holdBoth(2);
    const [a, b] = await Promise.all([openIntakeForInlineView(who), openIntakeForInlineView(who)]);
    expect(rows).toHaveLength(1);
    expect([a?.id, b?.id]).toEqual([rows[0]!.id, rows[0]!.id]);
    for (const opened of [a, b]) {
      const token = verifyIntakeToken(opened!.url.split("/intake/")[1]!);
      expect(token.ok && token.intake_id).toBe(rows[0]!.id);
    }
  });

  it("opens nothing when the other caller's form was already finished in between", async () => {
    const logged = vi.spyOn(console, "error");
    beforeInsert = (id) => rows.push(row({ id, status: "submitted" }));
    expect(await openIntakeForInlineView(who)).toBeNull();
    expect(logged).not.toHaveBeenCalled();
    expect(rows.map((r) => r.status)).toEqual(["submitted"]);
  });

  it("still makes one form when an earlier one was deleted", async () => {
    rows.push(row({ deleted_at: "2026-01-01T00:00:00Z" }));
    await openIntakeForInlineView(who);
    rows.at(-1)!.deleted_at = "2026-01-02T00:00:00Z";
    holdBoth(2);
    const [a, b] = await Promise.all([openIntakeForInlineView(who), openIntakeForInlineView(who)]);
    expect(rows.filter((r) => r.deleted_at === null).map((r) => r.id)).toEqual([a!.id]);
    expect(b!.id).toBe(a!.id);
  });

  it("a client whose only form was deleted costs two looks, and both callers get the same new form", async () => {
    rows.push(row({ deleted_at: "2026-01-01T00:00:00Z" }));
    holdBoth(2);
    const [a, b] = await Promise.all([openIntakeForInlineView(who), openIntakeForInlineView(who)]);
    expect(b!.id).toBe(a!.id);
    expect(rows.filter((r) => r.deleted_at === null).map((r) => r.id)).toEqual([a!.id]);
    expect(asked).toEqual(["live", "live", "all", "all", "add", "add", "live"]);
  });

  it("uses a form that appears between the two looks", async () => {
    afterLook = () => { afterLook = null; rows.push(row({ id: "just-made" })); };
    expect((await openIntakeForInlineView(who))?.id).toBe("just-made");
    expect(asked).toEqual(["live", "all"]);
    expect(rows).toHaveLength(1);
  });

  it("keeps two clients, and the same client id in two studios, apart", async () => {
    const opened = await Promise.all([
      openIntakeForInlineView(who),
      openIntakeForInlineView({ ...who, clientId: "other" }),
      openIntakeForInlineView({ ...who, studioId: "elsewhere" }),
    ]);
    expect(new Set(opened.map((o) => o!.id)).size).toBe(3);
  });
});

describe("what does not change", () => {
  it("a form already open is reused, whoever made it", async () => {
    rows.push(
      row({ id: "older", created_at: 1 }), row({ id: "made-earlier", created_at: 2 }), row({ created_at: 3, deleted_at: "2026-01-01T00:00:00Z" }));
    expect((await openIntakeForInlineView(who))?.id).toBe("made-earlier");
    // The indexes hold only forms that are not deleted, so the usual opening is one look with that condition.
    expect(asked).toEqual(["live"]);
    expect(rows).toHaveLength(3);
  });

  it.each(["submitted", "reviewed"])("a %s form is never opened again or replaced", async (status) => {
    rows.push(row({ status }));
    expect(await openIntakeForInlineView(who)).toBeNull();
    expect(rows).toHaveLength(1);
  });

  it("staff can still ask for a new form after a finished one, and the client gets that one", async () => {
    const first = await openIntakeForInlineView(who);
    rows[0]!.status = "submitted";
    const asked = await createIntakeRequestForClient({ ...who, requestedBy: "staff" });
    expect(asked!.id).not.toBe(first!.id);
    expect((await openIntakeForInlineView(who))?.id).toBe(asked!.id);
    expect(rows.map((r) => r.status)).toEqual(["submitted", "in_progress"]);
  });

  it("any other refusal by the database opens nothing", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    refusal = "42501";
    expect(await openIntakeForInlineView(who)).toBeNull();
    expect(rows).toHaveLength(0);
    quiet.mockRestore();
  });
});
