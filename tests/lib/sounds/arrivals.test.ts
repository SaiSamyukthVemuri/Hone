import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emitCheckoutComplete, onCheckoutComplete } from "@/lib/sounds/checkout";
import { claimForSound } from "@/lib/sounds/claim";
import { soundForNotifications } from "@/lib/sounds/choose";
import { emitFreshNotifications, onFreshNotifications } from "@/lib/sounds/fresh-notifications";
import { defaultSoundPreferences } from "@/lib/sounds/preferences";

const on = () => ({ ...defaultSoundPreferences(), on: true });

describe("which sound an arrival makes", () => {
  it("none while sounds are off", () => expect(soundForNotifications(defaultSoundPreferences(), ["new_booking"])).toBeNull());
  it("one only: the specific event before the general one", () => {
    expect(soundForNotifications(on(), ["intake_submitted", "new_booking"])).toBe("bloom");
    expect(soundForNotifications(on(), ["intake_submitted"])).toBe("pop");
    expect(soundForNotifications(on(), [])).toBeNull();
  });
  it("an event that is switched off is silent and does not fall back to the general sound", () => {
    const p = on();
    p.events.new_booking.on = false;
    expect(soundForNotifications(p, ["new_booking"])).toBeNull();
    expect(soundForNotifications(p, ["new_booking", "appointment_cancelled"])).toBe("chime");
  });
});

describe("one claim across tabs", () => {
  let store: Map<string, string>;
  beforeEach(() => {
    store = new Map();
    let last: Promise<unknown> = Promise.resolve();
    vi.stubGlobal("window", { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) } });
    vi.stubGlobal("navigator", { locks: { request: (_: string, fn: () => unknown) => (last = last.then(fn)) } });
  });
  afterEach(() => vi.unstubAllGlobals());
  it("two tabs asking together: exactly one gets it", async () => {
    const [a, b] = await Promise.all([claimForSound(["x"]), claimForSound(["x"])]);
    expect([a, b]).toEqual([["x"], []]);
    expect(await claimForSound(["x", "y"])).toEqual(["y"]);
  });
  it("blocked storage means silence, not a repeat", async () => {
    vi.stubGlobal("window", { localStorage: { getItem: () => null, setItem: () => { throw new Error("blocked"); } } });
    expect(await claimForSound(["x"])).toEqual([]);
  });
});

it("a failing sound never reaches the payment that asked for it", () => {
  let heard = 0;
  const offs = [onCheckoutComplete(() => { throw new Error("audio"); }), onCheckoutComplete(() => void heard++)];
  expect(emitCheckoutComplete).not.toThrow();
  offs.forEach((off) => off());
  emitCheckoutComplete();
  expect(heard).toBe(1);
});

it("a failing listener does not stop the notification feed", () => {
  const seen: string[] = [];
  const offs = [onFreshNotifications(() => { throw new Error("audio"); }), onFreshNotifications((f) => void seen.push(f.viewer))];
  expect(() => emitFreshNotifications({ viewer: "v", notifications: [] })).not.toThrow();
  offs.forEach((off) => off());
  emitFreshNotifications({ viewer: "w", notifications: [] });
  expect(seen).toEqual(["v"]);
});
