import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const STUDIO = "11111111-1111-4111-8111-111111111111";
const CLIENT = "22222222-2222-4222-8222-222222222222";
const PHOTO = "33333333-3333-4333-8333-333333333333";
const BLOCK = "44444444-4444-4444-8444-444444444444";
let row: Record<string, unknown> = {};
let hostedColumns = true;
let selects: string[] = [];
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: () => {
      let columns = "";
      const chain: Record<string, unknown> = {
        select: (c: string) => { columns = c; selects.push(c); return chain; },
        eq: () => chain, is: () => chain, order: () => chain, returns: () => chain,
        then: (done: (r: unknown) => unknown) => Promise.resolve(
          !hostedColumns && columns.includes("photo_title")
            ? { data: null, error: { code: "42703", message: "column treatment_images.photo_title does not exist" } }
            : { data: [row], error: null },
        ).then(done),
      };
      return chain;
    },
  }),
}));
vi.mock("@/lib/supabase/queries", () => ({
  getSessionBlockAreasByBlockIds: async () => new Map([[BLOCK, [{ area: "Upper lip", laterality: "center" }]]]),
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({ storage: { from: () => ({ createSignedUrl: async (path: string) => ({ data: { signedUrl: `https://example.test/${path}` } }) }) } }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
const { signedSessionPhotos } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/session-photos");
const { SessionPhotos } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/SessionPhotos");

const load = () => signedSessionPhotos({ studioId: STUDIO, clientId: CLIENT, sessionId: "s1" });
const shown = async () => renderToStaticMarkup(createElement(SessionPhotos, { clientId: CLIENT, photos: await load() }));

beforeEach(() => {
  hostedColumns = true;
  selects = [];
  row = {
    id: PHOTO, studio_id: STUDIO, client_id: CLIENT, storage_bucket: "treatment-images", storage_path: `${STUDIO}/${CLIENT}/${PHOTO}.jpg`,
    session_block_id: null, practitioner_note: "Two spots", capture_stage: null, session_blocks: null,
  };
});

describe("Photos from this visit: a photo's own details", () => {
  it("shows its title, area and side", async () => {
    Object.assign(row, { photo_title: "After the second pass", photo_area: "Chin", photo_side: "left" });
    const html = await shown();
    expect(html).toContain(">After the second pass<");
    expect(html).toContain(">Chin · Left<");
    expect(html).toContain('alt="Treatment photo, After the second pass, Chin · Left"');
    expect(html).toContain(">Two spots<");
  });

  it("shows its own side beside the treatment area it is attached to", async () => {
    Object.assign(row, { session_block_id: BLOCK, session_blocks: { primary_area: "Upper lip", side: "center", custom_area_detail: null }, photo_title: null, photo_area: null, photo_side: "right" });
    expect((await load())[0]).toMatchObject({ title: null, areaLabel: "Treatment area: Upper lip · Right" });
  });

  it("without its own details, still shows the treatment area", async () => {
    Object.assign(row, { session_block_id: BLOCK, session_blocks: { primary_area: "Upper lip", side: "center", custom_area_detail: null }, photo_title: null, photo_area: null, photo_side: null });
    expect((await load())[0].areaLabel).toMatch(/^Treatment area: Upper lip/);
  });

  it("still shows the photo while migration 0490 is not applied", async () => {
    hostedColumns = false;
    const photos = await load();
    expect(photos).toHaveLength(1);
    expect(photos[0]).toMatchObject({ title: null, areaLabel: null, note: "Two spots" });
    expect(selects).toHaveLength(2);
  });
});
