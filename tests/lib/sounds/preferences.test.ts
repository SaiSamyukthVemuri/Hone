import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SOUNDS, SOUND_EVENTS, soundEventFor, soundEventsFor } from "@/lib/sounds/registry";
import { compactSoundPreferences, defaultSoundPreferences, parseSoundPreferences, readSoundPreferences, withSoundPreferences } from "@/lib/sounds/preferences";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const OWNER_FILES: Record<string, string> = {
  Bloom: "fdd1d1419556c2b35572ad61aba00828aa0c7d7783f538b4aec124b187646ca0",
  Click: "46dfb40e670890e270a5fd69f25a8089302f1befe464c2da05ec0869d003a53c",
  Knock: "19f2dd398e16f54252812877ff883c6d5ddf7f9a257d1ed7c8af2f3496110c82",
  Pop: "3827020c73cf8899b78bbe11506e95950cb33868e4cfc12ec1f57a5b4d6ca2e5",
  Chime: "cf5aa6f5d8052b45cacb29377e74db41d1f73698ebd9682ab24b1523fff5d78b",
  "Soft bell": "3d9400e4c0cbf408ed9104d8b136090aaf5c1899fb2c2fc414168bd32aa3f855",
  "Double bell": "d90ade82316d9a644fb107012912c9838ec08cca5e924239ee779ef9721c092b",
};

describe("sounds", () => {
  it("ships the owner's seven files unchanged under their customer names", () => {
    const shipped = Object.fromEntries(Object.values(SOUNDS).map((s) => [s.name, createHash("sha256").update(readFileSync(path.join(process.cwd(), "public", s.src))).digest("hex")]));
    expect(shipped).toEqual(OWNER_FILES);
  });
  it("a specific event never falls back to the general sound, and anything else does", () => {
    expect(soundEventFor("new_booking")).toBe("new_booking");
    expect(soundEventFor("waitlist_offer_declined")).toBe("waitlist_activity");
    expect(soundEventFor("intake_submitted")).toBe("notification");
    expect(soundEventFor("constructor")).toBe("notification");
  });
  it("shows owner-only events to owners only", () => {
    expect(soundEventsFor(true)).toContain("waitlist_activity");
    expect(soundEventsFor(false)).not.toContain("waitlist_activity");
  });
});

describe("sound preferences", () => {
  it("are off, at 35, with the recommended sounds, for everyone who never chose", () => {
    for (const metadata of [undefined, null, {}, { sounds: "x" }, { sounds: { [B]: { on: true } } }]) {
      const p = readSoundPreferences(metadata, A);
      expect(p).toEqual(defaultSoundPreferences());
      expect([p.on, p.volume, p.events.new_booking]).toEqual([false, 35, { on: true, sound: "bloom" }]);
    }
  });
  it("come back exactly as saved, for that studio only, and leave other settings alone", () => {
    const p = defaultSoundPreferences();
    p.on = true; p.volume = 0; p.events.new_booking = { on: true, sound: "knock" }; p.events.notification.on = false;
    const first = withSoundPreferences({ other_choice: "kept" }, A, p);
    expect(Object.keys(first)).toEqual(["sounds"]);
    expect(readSoundPreferences(first, A)).toEqual(p);
    expect(readSoundPreferences(first, B)).toEqual(defaultSoundPreferences());
    const both = withSoundPreferences(first, B, { ...defaultSoundPreferences(), on: true });
    expect(readSoundPreferences(both, A)).toEqual(p);
    expect(readSoundPreferences(both, B).on).toBe(true);
  });
  it("keep notifications quiet during treatment unless the person turned that off, also for choices saved before it existed", () => {
    expect(readSoundPreferences({ sounds: { [A]: { on: true, volume: 60 } } }, A).quietInTreatment).toBe(true);
    const off = withSoundPreferences({}, A, { ...defaultSoundPreferences(), quietInTreatment: false });
    expect(off).toEqual({ sounds: { [A]: { quiet: false } } });
    expect(readSoundPreferences(off, A).quietInTreatment).toBe(false);
    expect(parseSoundPreferences({ ...defaultSoundPreferences(), quietInTreatment: undefined })?.quietInTreatment).toBe(true);
  });
  it("save only what differs, so restoring the defaults removes the studio's entry", () => {
    expect(compactSoundPreferences(defaultSoundPreferences())).toEqual({});
    const on = withSoundPreferences({}, A, { ...defaultSoundPreferences(), on: true });
    expect(on).toEqual({ sounds: { [A]: { on: true } } });
    expect(withSoundPreferences(on, A, defaultSoundPreferences())).toEqual({ sounds: {} });
  });
  it("ignore damaged saved values one by one", () => {
    const p = readSoundPreferences({ sounds: { [A]: { on: "yes", volume: 900, off: ["new_booking", 7], pick: { notification: "loud", new_booking: "chime" } } } }, A);
    expect([p.on, p.volume]).toEqual([false, 35]);
    expect(p.events.new_booking).toEqual({ on: false, sound: "chime" });
    expect(p.events.notification).toEqual({ on: true, sound: SOUND_EVENTS.notification.sound });
  });
  it("refuse an incomplete or invalid save", () => {
    const good = defaultSoundPreferences();
    expect(parseSoundPreferences(JSON.parse(JSON.stringify(good)))).toEqual(good);
    for (const bad of [null, [], {}, { ...good, on: 1 }, { ...good, volume: 35.5 }, { ...good, volume: 101 }, { ...good, events: {} }, { ...good, events: { ...good.events, new_booking: { on: true, sound: "toString" } } }]) {
      expect(parseSoundPreferences(bad)).toBeNull();
    }
  });
});
