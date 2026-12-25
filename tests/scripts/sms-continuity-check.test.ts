import { describe, expect, it } from "vitest";
// @ts-expect-error -- a plain .mjs operator script with no type declarations
import { compareContinuity, continuitySql, readResult } from "../../scripts/sms-continuity-check.mjs";

const STUDIO = "11111111-1111-4111-8111-111111111111";
const AT = "2026-12-22T06:00:00Z";
const BEFORE = {
  phase: "before", studio: STUDIO, at: AT, country: "CA",
  switches: { confirmations: true, reminder_24h: true, reminder_2h: false, waitlist: true },
  textable: { confirmations: 45, reminders: 45, united_states: 2, without_email: 1 },
  not_textable: { no_consent: 12, stopped: 1, no_usable_phone: 0 },
  waitlist: { sendable: 0, recorded_by_studio: 0 },
  due_48h: { reminder_24h: 4, reminder_2h: 0, united_states: 1, without_email: 0 },
  last_7_days: { tried: 15, delivered: 13, failed: 1 },
  registered_number_ending: null,
};
const AFTER = { ...BEFORE, phase: "after", textable: { ...BEFORE.textable, united_states: 0 }, due_48h: { ...BEFORE.due_48h, united_states: 0 }, last_7_days: { tried: 15, delivered: 14, failed: 1 }, registered_number_ending: "0100" };
const stops = (r: { lines: string[] }) => r.lines.filter((l) => l.startsWith("STOP"));

describe("compareContinuity", () => {
  it("passes when only the listed differences are there, and names each", () => {
    const r = compareContinuity(BEFORE, AFTER);
    expect(r.ok).toBe(true);
    expect(r.lines.filter((l: string) => l.startsWith("expected")).map((l: string) => l.split(" ")[1])).toEqual(["textable.united_states", "due_48h.united_states", "last_7_days.delivered"]);
  });
  it.each<[string, object, RegExp]>([
    ["a switch went off", { switches: { ...BEFORE.switches, reminder_24h: false } }, /switches\.reminder_24h was true, is false/],
    ["one client fewer can be texted", { textable: { ...AFTER.textable, reminders: 44 } }, /textable\.reminders was 45, is 44/],
    ["a reminder due soon would not go", { due_48h: { ...AFTER.due_48h, reminder_24h: 3 } }, /due_48h\.reminder_24h was 4, is 3/],
    ["a delivery went missing", { last_7_days: { tried: 15, delivered: 12, failed: 1 } }, /last_7_days\.delivered was 13, is 12/],
    ["a value is absent", { switches: {} }, /switches\.confirmations was true, is undefined/],
    ["another studio's result", { studio: "22222222-2222-4222-8222-222222222222" }, /studio was/],
  ])("stops when %s", (_name, change, message) => {
    const r = compareContinuity(BEFORE, { ...AFTER, ...change });
    expect(r.ok).toBe(false);
    expect(stops(r).join("\n")).toMatch(message);
  });
  it("stops before the release when the studio has no Canadian country, or waitlist consents it recorded itself", () => {
    expect(stops(compareContinuity({ ...BEFORE, country: null }, { ...AFTER, country: null })).join()).toMatch(/verified country/);
    const waitlist = { sendable: 1, recorded_by_studio: 1 };
    expect(stops(compareContinuity({ ...BEFORE, waitlist }, { ...AFTER, waitlist })).join()).toMatch(/the owner decides/);
    expect(compareContinuity(AFTER, BEFORE).ok).toBe(false);
  });
});

describe("continuitySql", () => {
  it("is one statement that reads, for one studio at one time", () => {
    for (const phase of ["before", "after"]) {
      const sql = continuitySql({ studio: STUDIO, phase, at: AT });
      expect(sql.startsWith("with ask as (select '11111111")).toBe(true);
      expect(sql.indexOf(";")).toBe(sql.length - 1);
      expect(sql).not.toMatch(/\b(insert|update|delete|alter|create|drop|truncate|lock)\b/i);
    }
  });
  it("asks the older schema nothing it does not have", () => {
    expect(continuitySql({ studio: STUDIO, phase: "before", at: AT })).not.toMatch(/sms_send_permission_facts|sms_platform_numbers|sms_consent_text_version/);
  });
  it.each([
    [{ studio: "x' or true --", phase: "before", at: AT }, /--studio/],
    [{ studio: STUDIO, phase: "during", at: AT }, /--phase/],
    [{ studio: STUDIO, phase: "after", at: "today" }, /--at/],
  ])("refuses %o", (ask, message) => {
    expect(() => continuitySql(ask)).toThrow(message);
  });
});

it("readResult reads the bare object, a row, and the Supabase CLI's rows", () => {
  for (const shape of [BEFORE, { result: BEFORE }, [{ result: BEFORE }], { rows: [{ result: JSON.stringify(BEFORE) }] }]) expect(readResult(JSON.stringify(shape))).toEqual(BEFORE);
});
