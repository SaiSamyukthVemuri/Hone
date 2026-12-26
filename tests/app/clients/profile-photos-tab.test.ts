// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { photoDetailsFromRow } from "@/app/(app)/clients/[id]/images/photo-details";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@/components/pending-link", () => ({
  PendingLink: ({ children, ...rest }: Record<string, unknown> & { children: unknown }) =>
    createElement("a", { href: rest.href, className: rest.className }, children as never),
}));
vi.mock("@/app/(app)/clients/[id]/images/PhotoUploadForm", () => ({
  PhotoUploadForm: ({ clientId }: { clientId: string }) => createElement("form", { "data-client": clientId }),
}));
vi.mock("@/app/(app)/clients/[id]/images/PhotoManagementControls", () => ({
  PhotoManagementControls: ({ photo }: { photo: { id: string; note: string | null } }) =>
    createElement("section", { "data-photo": photo.id }, photo.note),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
const archivePhoto = vi.hoisted(() => vi.fn());
const savePhoto = vi.hoisted(() => vi.fn(async () => ({ ok: true })));
vi.mock("@/app/(app)/clients/[id]/images/actions", () => ({ updateTreatmentImageDetailsAction: savePhoto, archiveTreatmentImageAction: archivePhoto }));
const recoveryCalls: Array<{ imageId: string; thumbUrl: string | null }> = [];
vi.mock("@/lib/images/use-grid-photo-recovery", () => ({
  // A full-size image (no thumbnail) gets a "#recovered" marker, so a dialog image that bypasses the
  // signed-URL recovery hook shows the raw URL and fails the assertions below.
  useGridPhotoRecovery: (i: { previewUrl: string | null; thumbUrl: string | null; imageId: string }) => (recoveryCalls.push({ imageId: i.imageId, thumbUrl: i.thumbUrl }), {
    state: { stage: i.thumbUrl ? "thumb" : i.previewUrl ? "original" : "broken", src: i.thumbUrl ?? (i.previewUrl ? `${i.previewUrl}#recovered` : null) },
    imgRef: { current: null },
    onError: () => {},
  }),
}));

const { PhotosTab } = await import("@/app/(app)/clients/[id]/_profile/tabs/PhotosTab");
type Data = Parameters<typeof PhotosTab>[0]["data"];

const photo = (id: string, stage: "before" | "after" | null, area: string | null, date: string, note: string | null) => ({
  id,
  captureStage: stage,
  takenAt: "2026-10-14T15:00:00Z",
  day: id === "p1" ? "2026-10-14" : "2026-12-11",
  sessionId: id === "p1" ? "session-1" : null,
  visitPhoto: id === "p1",
  details: photoDetailsFromRow({ capture_stage: stage, practitioner_note: note }),
  history: null,
  dateLabel: date,
  areaLabel: area,
  note,
  previewUrl: `https://storage.invalid/${id}.jpg`,
  thumbUrl: `https://storage.invalid/${id}-thumb.jpg`,
});
const DATA: Data = {
  photos: [
    photo("p1", "before", "Chin", "Oct 14, 2026", "Baseline documentation"),
    photo("p2", "after", "Chin", "Dec 11, 2026", "Progress documentation"),
    photo("p3", null, null, "Dec 12, 2026", null),
  ],
  more: false,
  sessionOptions: [],
  sessionScope: null,
  consent: { label: "Photo use consented", tone: "ok" },
};

let root: Root | null = null;
let host: HTMLElement | null = null;
function mount(data: Data = DATA) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(createElement(PhotosTab, { clientId: "c1", data })));
}
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});
const q = (sel: string) => host!.querySelector(sel);
const cards = () => [...host!.querySelectorAll('[data-testid="photo-card"]')];
const chip = (label: string) => [...host!.querySelectorAll<HTMLButtonElement>('[aria-label="Show photos"] button')].find((b) => b.textContent === label)!;
const click = (el: Element) => act(() => void el.dispatchEvent(new MouseEvent("click", { bubbles: true })));

describe("the Photos tab matches the reference", () => {
  it("opens the shared treatment-photo uploader directly in a dialog", () => {
    mount();
    const top = q('[data-testid="profile-tab-top"]')!;
    expect(top.querySelector("h2")!.textContent).toBe("Photos");
    const add = [...top.querySelectorAll("button")].find((button) => button.textContent?.includes("Add photo"))!;
    const dialog = q('[aria-labelledby="photo-upload-title"]')!;
    expect(dialog.querySelector("form")).toBeNull();
    click(add);
    expect(dialog.querySelector("form")?.getAttribute("data-client")).toBe("c1");
    expect(top.querySelector('a[href="/clients/c1/images"]')).toBeNull();
  });

  it("filters by treatment area and session, and keeps a scoped return to all photos", () => {
    mount({ ...DATA, sessionScope: "session-1" });
    const area = q('[data-testid="photos-panel"] select') as HTMLSelectElement;
    const session = host!.querySelectorAll<HTMLSelectElement>('[data-testid="photos-panel"] select')[1];
    act(() => {
      area.value = "Chin";
      area.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(cards()).toHaveLength(2);
    act(() => {
      session.value = "session-1";
      session.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(cards()).toHaveLength(1);
    expect(q('a[href="/clients/c1?tab=photos"]')?.textContent).toBe("Show all sessions");
  });

  it("shows the photo-consent status near the photos", () => {
    mount();
    expect(q('[data-testid="photos-consent"]')!.textContent).toBe("Photo use consented");
  });

  it("puts a Treatment photos panel with four filter chips, All pressed first", () => {
    mount();
    expect(q('[data-testid="photos-panel"] h2')!.textContent).toBe("Treatment photos");
    const chips = [...host!.querySelectorAll('[aria-label="Show photos"] button')];
    expect(chips.map((c) => [c.textContent, c.getAttribute("aria-pressed")])).toEqual([
      ["All", "true"],
      ["Before", "false"],
      ["After", "false"],
      ["Other", "false"],
    ]);
  });

  it("renders a card per photo with stage badge, area, compact date, note and Open", () => {
    mount();
    expect(cards()).toHaveLength(3);
    const first = cards()[0]!;
    expect(first.querySelector("img")!.getAttribute("src")).toBe("https://storage.invalid/p1-thumb.jpg");
    expect(first.textContent).toContain("Before");
    expect(first.querySelector("h3")!.textContent).toBe("Chin");
    expect(first.querySelector("time")!.textContent).toBe("Oct 14, 2026");
    expect(first.textContent).toContain("Baseline documentation");
    expect(first.querySelector('button[aria-label="Edit Chin from Oct 14, 2026"] svg')).toBeTruthy();
    expect(first.textContent).toContain("Select for compare");
    expect(first.textContent).toContain("Open");
    expect(cards()[2]!.querySelector("h3")!.textContent).toBe("Client photo");
    expect(cards()[2]!.querySelector("p")).toBeNull();
  });

  it("filters by label: Before, After and Other (no label)", () => {
    mount();
    click(chip("Before"));
    expect(chip("Before").getAttribute("aria-pressed")).toBe("true");
    expect(cards().map((c) => c.querySelector("time")!.textContent)).toEqual(["Oct 14, 2026"]);
    click(chip("After"));
    expect(cards().map((c) => c.querySelector("time")!.textContent)).toEqual(["Dec 11, 2026"]);
    click(chip("Other"));
    expect(cards().map((c) => c.querySelector("time")!.textContent)).toEqual(["Dec 12, 2026"]);
    click(chip("All"));
    expect(cards()).toHaveLength(3);
  });

  it("edits from a card without loading the full image and respects locked sessions", async () => {
    mount({ ...DATA, photos: [{ ...DATA.photos[0]!, visitPhoto: false }, ...DATA.photos.slice(1)] });
    expect(cards()[0]!.querySelector('button[aria-label^="Edit "]')).toBeNull();
    const pencil = cards()[1]!.querySelector('button[aria-label^="Edit "]')!;
    click(pencil);
    const dialog = cards()[1]!.querySelector('dialog[aria-label="Edit photo details"]')!;
    expect(dialog.querySelector("img")).toBeNull();
    expect(dialog.querySelector("textarea")!.value).toBe("Progress documentation");
    click([...dialog.querySelectorAll("button")].find((b) => b.textContent === "Cancel")!);
    expect(savePhoto).not.toHaveBeenCalled();
    expect(dialog.querySelector("form")).toBeNull();
    click(pencil);
    await act(async () => { dialog.querySelector("form")!.requestSubmit(); });
    expect(savePhoto).toHaveBeenCalledWith(expect.objectContaining({ imageId: "p2", clientId: "c1" }));
    expect(dialog.querySelector("form")).toBeNull();
  });

  it("Open shows the full photo in a dialog", () => {
    mount();
    click([...cards()[1]!.querySelectorAll("button")].find((b) => b.textContent === "Open")!);
    const dialog = q('dialog:not([data-testid]):not([aria-labelledby="photo-upload-title"])')!;
    expect(dialog.querySelector("h2")!.textContent).toBe("Chin");
    expect(dialog.textContent).toContain("After · Dec 11, 2026");
    // The full photo goes through the same signed-URL recovery as the grid (60 s URLs), original variant.
    expect(dialog.querySelector("img")!.getAttribute("src")).toBe("https://storage.invalid/p2.jpg#recovered");
    expect(recoveryCalls).toContainEqual({ imageId: "p2", thumbUrl: null });
  });

  it("shows the empty state when there are no photos", () => {
    mount({ ...DATA, photos: [], more: false, consent: null });
    expect(q('[data-testid="photos-panel"]')!.textContent).toContain("No photos");
    expect(q('[data-testid="photos-consent"]')).toBeNull();
  });
});

describe("compare two photos (owner decision 12 Dec 2026)", () => {
  const compareBtn = () => q('[data-testid="photos-compare"]') as HTMLButtonElement;
  const selectBtn = (i: number) =>
    [...cards()[i]!.querySelectorAll("button")].find((b) => /Select for compare|Selected/.test(b.textContent ?? ""))! as HTMLButtonElement;

  it("confirms the exact photo and clears only its selection on success", async () => {
    mount();
    click(selectBtn(0));
    click(selectBtn(1));
    const card = cards()[1]!;
    const remove = card.querySelector('button[aria-label="Delete Chin from Dec 11, 2026"]')!;
    click(remove);
    const dialog = card.querySelector<HTMLDialogElement>("dialog[aria-label='Delete photo']")!;
    expect(dialog.textContent).toContain("Chin from Dec 11, 2026");
    expect(dialog.querySelector("img")?.getAttribute("src")).toBe("https://storage.invalid/p2-thumb.jpg");
    dialog.close = () => dialog.dispatchEvent(new Event("close"));
    click(dialog.querySelector("button")!);
    expect(card.querySelector("dialog[aria-label='Delete photo']")).toBeNull();
    expect(archivePhoto).not.toHaveBeenCalled();
    expect(compareBtn().textContent).toContain("2/2");
    click(remove);
    const confirm = card.querySelector<HTMLButtonElement>("dialog[aria-label='Delete photo'] button:last-child")!;
    archivePhoto.mockResolvedValueOnce({ ok: false, error: "Unable to archive" });
    await act(async () => { confirm.click(); });
    expect(card.querySelector('[role="alert"]')?.textContent).toBe("Unable to archive");
    expect(compareBtn().textContent).toContain("2/2");
    archivePhoto.mockResolvedValueOnce({ ok: true });
    await act(async () => { confirm.click(); });
    expect(archivePhoto).toHaveBeenLastCalledWith({ imageId: "p2", clientId: "c1" });
    expect(compareBtn().textContent).toContain("1/2");
    expect(selectBtn(0).getAttribute("aria-pressed")).toBe("true");
    expect(card.querySelector("dialog[aria-label='Delete photo']")).toBeNull();
  });

  it("does not offer deletion for locked or historical photos", () => {
    const original = DATA.photos[0]!;
    mount({ ...DATA, photos: [
      { ...original, visitPhoto: false },
      { ...original, id: "historical", visitPhoto: false, history: { annotation: original.details, note: "Original", stage: "before" } },
    ] });
    expect(q('button[aria-label^="Delete "]')).toBeNull();
  });

  it("starts at Compare (0/2), disabled", () => {
    mount();
    expect(compareBtn().textContent).toBe("Compare photos (0/2)");
    expect(compareBtn().disabled).toBe(true);
  });

  it("selects at most two, then blocks a third until one is cleared", () => {
    mount();
    click(selectBtn(0));
    expect(selectBtn(0).textContent).toBe("Selected ✓");
    expect(selectBtn(0).getAttribute("aria-pressed")).toBe("true");
    expect(compareBtn().textContent).toBe("Compare photos (1/2)");
    expect(compareBtn().disabled).toBe(true);
    click(selectBtn(1));
    expect(compareBtn().textContent).toBe("Compare photos (2/2)");
    expect(compareBtn().disabled).toBe(false);
    expect(selectBtn(2).disabled).toBe(true);
    click(selectBtn(2));
    expect(compareBtn().textContent).toBe("Compare photos (2/2)");
    click(selectBtn(0));
    expect(compareBtn().textContent).toBe("Compare photos (1/2)");
    expect(selectBtn(2).disabled).toBe(false);
  });

  it("opens the two photos side by side, full size, labelled", () => {
    mount();
    click(selectBtn(1));
    click(selectBtn(0));
    click(compareBtn());
    const dialog = q('[data-testid="photos-compare-dialog"]')!;
    const imgs = [...dialog.querySelectorAll("img")].map((i) => i.getAttribute("src"));
    expect(imgs).toEqual(["https://storage.invalid/p1.jpg#recovered", "https://storage.invalid/p2.jpg#recovered"]);
    expect(recoveryCalls).toContainEqual({ imageId: "p1", thumbUrl: null });
    const captions = [...dialog.querySelectorAll("figcaption")];
    expect(captions.map((f) => f.querySelector("time")?.textContent)).toEqual(["Oct 14, 2026", "Dec 11, 2026"]);
    expect(captions.map((f) => f.querySelector("p")?.textContent)).toEqual(["Chin", "Chin"]);
    expect(captions[0].textContent).toContain("Baseline documentation");
    expect(captions[1].textContent).toContain("Progress documentation");
    expect(dialog.textContent).toContain("58 days apart");
    expect(dialog.textContent).toContain("Display only. Nothing is saved.");
  });

  it("Clear empties the selection and closes the comparison", () => {
    mount();
    click(selectBtn(0));
    click(selectBtn(1));
    click(compareBtn());
    const clear = [...host!.querySelectorAll("button")].find((b) => b.textContent === "Clear")!;
    click(clear);
    expect(compareBtn().textContent).toBe("Compare photos (0/2)");
    expect(q('[data-testid="photos-compare-dialog"] img')).toBeNull();
    expect(cards().some((c) => c.getAttribute("data-selected") === "true")).toBe(false);
  });
});

describe("the Photos tab stays inside the photo scope boundary", () => {
  const src = readFileSync("app/(app)/clients/[id]/_profile/tabs/PhotosTab.tsx", "utf8");
  const data = readFileSync("app/(app)/clients/[id]/_profile/tabs/photos-data.ts", "utf8");
  const exec = src.split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");

  // Owner decision 12 Dec 2026: the Photos tab may show ONE display-only comparison of two
  // already-signed photos of this client, side by side. Anything that saves, edits, draws on,
  // exports or uploads a comparison is still outside the boundary.
  it("allows only a display-only comparison: nothing persists, draws, exports or uploads", () => {
    expect(exec).not.toMatch(/slider|<input[^>]*type="range"|<canvas|getContext\(|toDataURL|toBlob/i);
    expect(exec).not.toMatch(/annotat|sketch|drawing|\bOCR\b/i);
    expect(exec).not.toMatch(/localStorage|sessionStorage|indexedDB|\bfetch\(|FormData|download=|createObjectURL|navigator\.share/);
    expect(exec).not.toMatch(/from "[^"]*actions"|from "[^"]*images\/actions"|"use server"/);
    expect(exec).toContain("Display only. Nothing is saved.");
  });

  it("compares only photos this client's tab already loaded and signed", () => {
    expect(exec).toMatch(/\.map\(\(id\) => data\.photos\.find\(\(p\) => p\.id === id\)\)/);
    // The compare figure shows the loaded photo's own signed URL; an expired one is re-minted only through the
    // grid's existing recovery hook (same per-client signed-url route), never a new signing path.
    expect(exec).toMatch(/<FullPhoto\s+clientId=\{clientId\}\s+photo=\{p\}/);
    expect(exec).toMatch(/function FullPhoto[\s\S]{0,300}useGridPhotoRecovery\(\{\s*previewUrl: photo\.previewUrl,\s*thumbUrl: null,/);
  });

  it("signs only through the shared, path-validating signer and never touches storage paths or the admin client", () => {
    expect(data).toContain('from "../../images/sign-treatment-image"');
    expect(data).not.toMatch(/createAdminClient|storage_path|createSignedUrl|getPublicUrl/);
    expect(data).toContain('.eq("studio_id", studioId)');
    expect(data).toContain('.eq("client_id", clientId)');
    expect(data).toContain('.is("deleted_at", null)');
  });

  it("loads only on the Photos tab", () => {
    expect(data).toContain('if (args.activeTab !== "photos") return null;');
  });
});
