import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ asked: [] as string[], releases: [] as Array<() => void> }));
const held = <T,>(name: string, value: T): Promise<T> => {
  h.asked.push(name);
  return new Promise((resolve) => h.releases.push(() => resolve(value)));
};
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("notFound"); }, useRouter: () => ({}) }));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({ studio: { id: "s1", timezone: "UTC" } }),
  getPractitionersForStudio: () => held("practitioners", []),
  getSessionBlockAreasByBlockIds: async () => new Map(),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "is"]) q[m] = () => q;
      q.maybeSingle = async () => ({ data: { id: "c1", name: "Synthetic Client", email: null, portrait_image_id: null }, error: null });
      q.order = () => held(table, { data: [], error: null });
      return q;
    },
  }),
}));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ storage: {} }) }));
vi.mock("@/lib/intake/queries", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getIntakeHistoryForClient: () => held("history", []),
}));
vi.mock("@/lib/consent/queries", () => ({
  getPortalPhotoConsentsForPractitionerView: () => held("portal photo consents", []),
  getPhotoConsentStateForClient: () => held("photo consent", null),
}));
vi.mock("@/app/(app)/clients/[id]/images/photo-sessions", () => ({ loadPhotoSessions: () => held("visits", []) }));
const { default: IntakePage } = await import("@/app/(app)/clients/[id]/intake/page");
const { default: PhotosPage } = await import("@/app/(app)/clients/[id]/images/page");
const settle = () => new Promise((r) => setTimeout(r, 0));
beforeEach(() => {
  h.asked = [];
  h.releases = [];
});

describe("client record pages ask their independent questions together", () => {
  it("Health intake asks for photo consents, past intakes and practitioners in one step", async () => {
    const page = IntakePage({ params: Promise.resolve({ id: "c1" }), searchParams: Promise.resolve({}) });
    await settle();
    expect(h.asked.sort()).toEqual(["history", "portal photo consents", "practitioners"]);
    h.releases.forEach((release) => release());
    await page;
  });
  it("Treatment Photos asks for photos, visits and photo consent in one step", async () => {
    const page = PhotosPage({ params: Promise.resolve({ id: "c1" }) });
    await settle();
    expect(h.asked.sort()).toEqual(["photo consent", "treatment_images", "visits"]);
    h.releases.forEach((release) => release());
    await page;
  });
});
