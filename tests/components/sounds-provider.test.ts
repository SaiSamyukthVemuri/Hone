// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const player = vi.hoisted(() => ({ ready: false, playSound: vi.fn(async () => true) }));
vi.mock("@/lib/sounds/player", () => ({ canPlay: () => player.ready, playSound: player.playSound, readyFromPress: async () => true, stopSound: () => {}, previewSound: async () => true }));
import { SoundsForm } from "@/app/(app)/settings/sounds/SoundsForm";
import { SoundsProvider } from "@/components/sounds/sounds-provider";
import { emitFreshNotifications } from "@/lib/sounds/fresh-notifications";
import { defaultSoundPreferences } from "@/lib/sounds/preferences";

let host: HTMLElement;
let root: Root;
const saves: ((r: { ok: boolean }) => void)[] = [];
const arrive = async (id: string) => {
  await act(async () => { emitFreshNotifications({ viewer: "v", notifications: [{ id, type: "new_booking" }] }); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
};

beforeEach(() => {
  localStorage.clear();
  saves.length = 0;
  player.ready = false;
  player.playSound.mockClear();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  act(() => root.render(createElement(SoundsProvider, { viewer: "v", initial: { ...defaultSoundPreferences(), on: true }, saveAction: () => new Promise<{ ok: boolean }>((done) => saves.push(done)) } as never, createElement(SoundsForm, { events: ["new_booking"] }))));
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

it("a tab that cannot play yet leaves the arrival for one that can", async () => {
  await arrive("1");
  expect(player.playSound).not.toHaveBeenCalled();
  player.ready = true;
  await arrive("1");
  expect(player.playSound).toHaveBeenCalledTimes(1);
  await arrive("1");
  expect(player.playSound).toHaveBeenCalledTimes(1);
});

it("the signed-in page itself is inside the provider, so the Sounds page shows its controls", () => {
  expect(host.querySelector('[role="switch"], input[type="checkbox"]')).not.toBeNull();
  const layout = readFileSync("app/(app)/layout.tsx", "utf8");
  const page = layout.indexOf("<AppMain>{children}</AppMain>");
  expect(page).toBeGreaterThan(layout.indexOf("<SoundsProvider"));
  expect(page).toBeLessThan(layout.indexOf("</SoundsProvider>"));
});

it("says Saved only when the last of two quick changes is saved", async () => {
  const [master, event] = [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
  await act(async () => event!.click());
  await act(async () => master!.click());
  await act(async () => saves[0]!({ ok: true }));
  expect(host.textContent).not.toContain("Saved");
  await act(async () => saves[1]!({ ok: true }));
  expect(host.textContent).toContain("Saved");
});
