// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const start = vi.fn();
const node = () => ({ connect: (next: unknown) => next, disconnect: () => {}, start, stop: () => {}, gain: { value: 1 } });
let deliver: (r: unknown) => void;

beforeEach(() => {
  vi.resetModules();
  start.mockClear();
  vi.stubGlobal("AudioContext", class { state = "running"; destination = {}; decodeAudioData = async () => ({}); createBufferSource = node; createGain = node; });
  vi.stubGlobal("fetch", () => new Promise((done) => { deliver = done; }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it.each([["visible", true], ["hidden", false]] as const)("a sound that finishes loading while the tab is %s starts: %s", async (state, starts) => {
  const { playSound, readyFromPress } = await import("@/lib/sounds/player");
  expect(await readyFromPress()).toBe(true);
  const played = playSound("bloom", 35);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
  deliver({ ok: true, arrayBuffer: async () => new ArrayBuffer(1) });
  expect(await played).toBe(starts);
  expect(start).toHaveBeenCalledTimes(starts ? 1 : 0);
});
