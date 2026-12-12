// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "node:fs";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@/components/pending-link", () => ({
  PendingLink: ({ children, pendingLabel: _p, ...rest }: Record<string, unknown> & { children: unknown }) =>
    createElement("a", rest, children as never),
}));
vi.mock("@/lib/images/use-grid-photo-recovery", () => ({
  useGridPhotoRecovery: (i: { previewUrl: string | null; thumbUrl: string | null }) => ({
    state: { stage: i.thumbUrl ? "thumb" : i.previewUrl ? "preview" : "broken", src: i.thumbUrl ?? i.previewUrl },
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
  it("has the tab heading with Add photo going to the existing upload page", () => {
    mount();
    const top = q('[data-testid="profile-tab-top"]')!;
    expect(top.querySelector("h2")!.textContent).toBe("Photos");
    const add = [...top.querySelectorAll("a")].find((a) => a.textContent?.includes("Add photo"))!;
    expect(add.getAttribute("href")).toBe("/clients/c1/images");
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
    expect(first.querySelector("button")!.textContent).toBe("Open");
    expect(cards()[2]!.querySelector("h3")!.textContent).toBe("Client photo");
    expect(cards()[2]!.textContent).toContain("No note");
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

  it("Open shows the full photo in a dialog", () => {
    mount();
    click(cards()[1]!.querySelector("button")!);
    const dialog = q("dialog")!;
    expect(dialog.querySelector("h2")!.textContent).toBe("Chin");
    expect(dialog.textContent).toContain("After · Dec 11, 2026");
    expect(dialog.querySelector("img")!.getAttribute("src")).toBe("https://storage.invalid/p2.jpg");
  });

  it("shows the empty state when there are no photos", () => {
    mount({ photos: [], more: false, consent: null });
    expect(q('[data-testid="photos-panel"]')!.textContent).toContain("No photos");
    expect(q('[data-testid="photos-consent"]')).toBeNull();
  });
});

describe("the Photos tab stays inside the photo scope boundary", () => {
  const src = readFileSync("app/(app)/clients/[id]/_profile/tabs/PhotosTab.tsx", "utf8");
  const data = readFileSync("app/(app)/clients/[id]/_profile/tabs/photos-data.ts", "utf8");
  const exec = src.split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");

  it("has no comparison, slider or drawing UI (comparison is deferred)", () => {
    expect(exec).not.toMatch(/side-by-side|\bcompar(e|es|ed|ing|ison)\b|slider|<input[^>]*type="range"|<canvas/i);
    expect(exec).not.toMatch(/before\s*[/-]\s*after/i);
    expect(exec).not.toMatch(/annotat|sketch|drawing|\bOCR\b/i);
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
