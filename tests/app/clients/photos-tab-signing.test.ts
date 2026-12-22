import { beforeEach, describe, expect, it, vi } from "vitest";

const STUDIO = "11111111-1111-4111-8111-111111111111";
const CLIENT = "22222222-2222-4222-8222-222222222222";
const imageId = (i: number) => `33333333-3333-4333-8333-${String(i).padStart(12, "0")}`;
const pathOf = (i: number) => `${STUDIO}/${CLIENT}/${imageId(i)}.jpg`;
const thumbOf = (i: number) => `${STUDIO}/${CLIENT}/${imageId(i)}.thumb.webp`;
type Row = Record<string, unknown> & { id: string; studio_id: string; client_id: string; deleted_at: string | null };
const h = vi.hoisted(() => ({
  rows: [] as Record<string, unknown>[],
  requests: [] as string[],
  signed: [] as string[],
  ttls: [] as number[],
  missing: new Set<string>(),
  storageDown: false,
  alerts: [] as Array<Record<string, unknown>>,
  alertGate: null as Promise<void> | null,
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: async (a: Record<string, unknown>) => { h.alerts.push(a); await h.alertGate; } }));
vi.mock("@/lib/supabase/queries", () => ({ getSessionBlockAreasByBlockIds: async () => new Map() }));
vi.mock("@/lib/consent/queries", () => ({ getPhotoConsentStateForClient: async () => null }));
vi.mock("@/app/(app)/clients/[id]/images/photo-sessions", () => ({ loadPhotoSessions: async () => [] }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: () => {
      let rows = h.rows as Row[];
      const run = () => { h.requests.push("rows"); return { data: rows, error: null }; };
      const q = {
        select: () => q,
        eq: (c: string, v: unknown) => { rows = rows.filter((r) => r[c] === v); return q; },
        in: (c: string, v: unknown[]) => { rows = rows.filter((r) => v.includes(r[c])); return q; },
        is: (c: string, v: unknown) => { rows = rows.filter((r) => r[c] === v); return q; },
        order: () => q,
        limit: (n: number) => { rows = rows.slice(0, n); return q; },
        maybeSingle: async () => { const r = run(); return { data: r.data[0] ?? null, error: null }; },
        then: (resolve: (v: unknown) => unknown) => Promise.resolve(run()).then(resolve),
      };
      return q;
    },
  }),
}));
const sign = (path: string, ttl: number) => {
  h.ttls.push(ttl);
  if (h.storageDown || h.missing.has(path)) return null;
  h.signed.push(path);
  return `https://storage.test/${path}`;
};
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    storage: {
      from: () => ({
        createSignedUrl: async (path: string, ttl: number) => {
          h.requests.push("sign");
          const signedUrl = sign(path, ttl);
          return signedUrl ? { data: { signedUrl }, error: null } : { data: null, error: { message: "x" } };
        },
        createSignedUrls: async (paths: string[], ttl: number) => {
          h.requests.push("sign");
          if (h.storageDown) return { data: null, error: { message: "x" } };
          return {
            data: [...paths].reverse().map((path) => { const signedUrl = sign(path, ttl); return { path, signedUrl, error: signedUrl ? null : "missing" }; }),
            error: null,
          };
        },
      }),
    },
  }),
}));
const { loadPhotosTabData } = await import("@/app/(app)/clients/[id]/_profile/tabs/photos-data");
const row = (i: number, over: Partial<Row> = {}): Row => ({
  id: imageId(i), studio_id: STUDIO, client_id: CLIENT, deleted_at: null, created_at: "2026-11-01T10:00:00Z",
  storage_bucket: "treatment-images", storage_path: pathOf(i), session_id: null, session_block_id: null,
  practitioner_note: null, capture_stage: null, sessions: null, session_blocks: [], ...over,
});
const load = async () => (await loadPhotosTabData({ activeTab: "photos", studioId: STUDIO, clientId: CLIENT, timeZone: "UTC" }))!.photos;
beforeEach(() => {
  h.rows = [row(1), row(2), row(3)];
  h.requests = []; h.signed = []; h.ttls = []; h.alerts = [];
  h.missing = new Set();
  h.storageDown = false;
  h.alertGate = null;
});

describe("the Photos tab signs its photos together", () => {
  it("asks storage twice for a full tab, not twice or more per photo", async () => {
    h.rows = Array.from({ length: 24 }, (_, i) => row(i));
    const photos = await load();
    expect(photos).toHaveLength(24);
    photos.forEach((p, i) => expect(p).toMatchObject({ id: imageId(i), previewUrl: `https://storage.test/${pathOf(i)}`, thumbUrl: `https://storage.test/${thumbOf(i)}` }));
    expect(h.requests).toEqual(["rows", "rows", "sign", "sign"]);
    expect(new Set(h.ttls)).toEqual(new Set([60]));
  });
  it("asks storage for nothing when there are no photos", async () => {
    h.rows = [];
    expect(await load()).toEqual([]);
    expect(h.requests).toEqual(["rows"]);
  });
  it("keeps the photo when only its thumbnail is missing, with no alert", async () => {
    h.missing.add(thumbOf(2));
    const photos = await load();
    expect(photos[1]).toMatchObject({ previewUrl: `https://storage.test/${pathOf(2)}`, thumbUrl: null });
    expect(photos[2].thumbUrl).toBe(`https://storage.test/${thumbOf(3)}`);
    expect(h.alerts).toEqual([]);
  });
  it("never signs a thumbnail whose original could not be signed, and reports that photo", async () => {
    h.missing.add(pathOf(2));
    const photos = await load();
    expect(photos[1]).toMatchObject({ previewUrl: null, thumbUrl: null });
    expect(h.signed).not.toContain(thumbOf(2));
    expect(h.alerts).toHaveLength(1);
    expect(h.alerts[0]).toMatchObject({ severity: "warning", event: "treatment_image_sign_failed", studioId: STUDIO, route: "/clients/[id]?tab=photos", safeDetails: { imageId: imageId(2) } });
  });
  it("refuses a path that belongs to another client before it reaches storage", async () => {
    const foreign = `${STUDIO}/99999999-9999-4999-8999-999999999999/${imageId(2)}.jpg`;
    h.rows = [row(1), row(2, { storage_path: foreign }), row(3)];
    const photos = await load();
    expect(photos.map((p) => p.previewUrl !== null)).toEqual([true, false, true]);
    expect(h.signed).not.toContain(foreign);
    expect(h.alerts).toHaveLength(1);
    expect(h.alerts[0]).toMatchObject({ severity: "critical", event: "treatment_image_sign_rejected_invalid_path", safeDetails: { imageId: imageId(2), reason: "path_client_mismatch" } });
  });
  it("shows the tab without pictures when storage is down", async () => {
    h.storageDown = true;
    const photos = await load();
    expect(photos.map((p) => [p.previewUrl, p.thumbUrl])).toEqual([[null, null], [null, null], [null, null]]);
    expect(h.alerts).toHaveLength(3);
  });
  it("sends its alerts together while it signs, and waits for them before it answers", async () => {
    h.rows = [row(1, { storage_path: `${STUDIO}/99999999-9999-4999-8999-999999999999/${imageId(1)}.jpg` }), row(2), row(3), row(4)];
    h.missing = new Set([pathOf(2), pathOf(3)]);
    let release: () => void = () => {};
    h.alertGate = new Promise<void>((resolve) => { release = resolve; });
    let done = false;
    const photos = load().finally(() => { done = true; });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(h.alerts).toHaveLength(3);
    expect(h.signed).toEqual([pathOf(4), thumbOf(4)]);
    expect(done).toBe(false);
    release();
    expect((await photos).map((p) => p.thumbUrl)).toEqual([null, null, null, `https://storage.test/${thumbOf(4)}`]);
  });
});
