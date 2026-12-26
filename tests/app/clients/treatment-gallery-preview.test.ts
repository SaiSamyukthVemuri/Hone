// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TreatmentImagesManager } from "@/app/(app)/clients/[id]/images/TreatmentImagesManager";
import { photoDetailsFromRow } from "@/app/(app)/clients/[id]/images/photo-details";
import { inStudio } from "@/tests/helpers/studio-shell";

const sign = vi.hoisted(() => vi.fn());
vi.mock("@/app/(app)/clients/[id]/images/actions", () => ({ getTreatmentImageSignedUrlAction: sign }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

type Props = ComponentProps<typeof TreatmentImagesManager>;
const photo = {
  id: "photo-a", clientScope: true, visitPhoto: false, captureStage: null, sessionDate: null,
  createdAt: "2026-11-17T02:00:00Z", previewUrl: "/original", thumbUrl: "/thumb",
  scopeLabel: "Client photo", areaLabel: null, note: null, history: null,
  details: photoDetailsFromRow({ photo_title: "First visit" }),
};

let host: HTMLElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  sign.mockReset();
  vi.unstubAllGlobals();
});

function render(props: Omit<Props, "clientId">, timeZone = "UTC") {
  const gallery = createElement(TreatmentImagesManager, { clientId: "client", ...props });
  act(() => root.render(inStudio(timeZone, gallery)));
}

it("signs each open, shows a dropped request and recovers on the same photo", async () => {
  const pending = Promise.withResolvers<never>();
  sign.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ ok: true, url: "/fresh" });
  render({ images: [photo] });
  const opener = host.querySelector<HTMLButtonElement>('[aria-label="View larger treatment photo"]')!;
  const dialog = () => host.querySelector('[role="dialog"][aria-label="Treatment photo preview"]')!;
  opener.focus();
  act(() => opener.click());
  expect(dialog().textContent).toContain("Loading preview…");
  expect(dialog().contains(document.activeElement)).toBe(true);
  await act(async () => pending.reject(new Error("offline")));
  expect(dialog().textContent).toContain("Image not available");
  expect(dialog().querySelector("img")).toBeNull();
  act(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
  expect(document.activeElement).toBe(opener);

  await act(async () => opener.click());
  expect(sign.mock.calls).toEqual([[{ imageId: photo.id }], [{ imageId: photo.id }]]);
  expect(dialog().querySelector("img")?.getAttribute("src")).toBe("/fresh");
  render({ images: [] });
  act(() => dialog().querySelector<HTMLButtonElement>('[aria-label="Close preview"]')!.click());
  expect(host.textContent).toContain("No treatment photos yet");
  expect(document.activeElement).toBe(host.querySelector('[aria-label="Treatment photos"]'));
});

it("updates the studio date and portrait controls even when the image list is unchanged", () => {
  const images = [photo, {
    ...photo, id: "photo-b", clientScope: false, visitPhoto: true, sessionDate: photo.createdAt,
    scopeLabel: "Session photo",
  }];
  render({ images });
  expect(host.textContent).toContain("Session Nov 17, 2026");
  render({ images }, "America/New_York");
  expect(host.textContent).toContain("Session Nov 16, 2026");
  expect(host.textContent).not.toContain("Use as ID photo");
  render({ images, portraitEnabled: true });
  expect(host.textContent?.match(/Use as ID photo/g)).toHaveLength(1);
  render({ images, portraitEnabled: true, portraitImageId: photo.id });
  expect(host.textContent).toContain("Remove ID photo");
  render({ images, portraitEnabled: false, portraitImageId: photo.id });
  expect(host.textContent).not.toContain("Remove ID photo");
});

it("uses refreshed thumbnails, labels and visit permissions when reopening from the text button", async () => {
  const visit = { ...photo, clientScope: false, visitPhoto: true, sessionDate: photo.createdAt, scopeLabel: "Session photo" };
  sign.mockResolvedValueOnce({ ok: true, url: "/first" }).mockResolvedValueOnce({ ok: true, url: "/second" });
  render({ images: [visit] });
  const opener = [...host.querySelectorAll("button")].find((button) => button.textContent === "View larger")!;
  const preview = () => host.querySelector('[aria-label="Treatment photo preview"]')!;
  expect(host.querySelector('[aria-label^="Delete First visit"]')).not.toBeNull();
  await act(async () => opener.click());
  expect(preview().querySelector("img")?.getAttribute("src")).toBe("/first");
  expect(preview().querySelector('[data-testid="capture-stage"]')).not.toBeNull();
  act(() => preview().querySelector<HTMLButtonElement>('[aria-label="Close preview"]')!.click());

  const details = { ...photo.details, title: "Updated visit" };
  render({ images: [{
    ...visit, details, thumbUrl: "/renewed", visitPhoto: false,
    history: { annotation: details, note: "", stage: null },
  }] });
  expect(host.querySelector("img")?.getAttribute("src")).toBe("/renewed");
  expect(host.querySelector('[aria-label="Edit Updated visit"]')).not.toBeNull();
  expect(host.querySelector('[aria-label^="Delete "]')).toBeNull();
  await act(async () => opener.click());
  expect(preview().textContent).toContain("Updated visit");
  expect(preview().querySelector("img")?.getAttribute("src")).toBe("/second");
  expect(preview().querySelector('[data-testid="capture-stage"]')).toBeNull();
  expect(sign).toHaveBeenCalledTimes(2);
});
