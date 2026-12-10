import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import * as templates from "@/lib/sms/templates";
import { smsStudioLabel } from "@/lib/sms/templates";
import { invitationSmsDeadlineLabel } from "@/lib/waitlist/invitation-deadline";
import { gsm7CharUnits } from "@/lib/sms/gsm7";

const SHORT = `https://hone.care/i/${"Z".repeat(22)}`;
const LONG = "https://hone.care/manage/x";
const BUDGET = 24;
const SEPARATORS = /[ ,&+:;/\\|([{<"_~*#=-]/;
const GSM = (s: string) =>
  [...s.normalize("NFC")].map((c) => (gsm7CharUnits(c) !== null ? c : c.normalize("NFKD").replace(/\p{M}/gu, ""))).join("");

const NAMES: Record<string, string> = {
  "25 characters": "Bright Skin Laser Clinic1",
  "31 characters": "Smooth Skin Electrolysis Studio",
  "60 characters": "The Downtown Electrolysis and Laser Hair Removal Studio Group",
  "one 40-character word": "Electrolysisandlaserhairremovalstudiosxx",
  accented: "Électrolyse Ça Va Clinique de Montréal Québec",
  "accented, 31 characters": "Clínica Depilación Señora Muñoz",
  "separator before the cut": "Laser & Coooooooooooooooooooooooooooooo",
  "separator only first word": "& Electrolysisandlaserhairremovalstudio",
};

function checkCut(name: string, label: string, budget: number | null) {
  const rendered = GSM(name);
  expect(label).not.toBe("Your clinic");
  expect(label.length).toBeGreaterThan(0);
  if (budget !== null) expect(label.length).toBeLessThanOrEqual(budget);
  expect(rendered.startsWith(label), `${label} is a prefix of ${rendered}`).toBe(true);
  expect(label).not.toMatch(new RegExp(`${SEPARATORS.source}$`));
  if (label === rendered || SEPARATORS.test(rendered[label.length])) return;
  expect(label.replace(/^[^\p{L}\p{N}]*/u, "").includes(" "), `${name} -> ${label}: a mid-word cut only inside a first word longer than the budget`).toBe(false);
  if (budget !== null) {
    const firstWord = rendered.replace(/^[^\p{L}\p{N}]*/u, "").split(" ")[0];
    expect(rendered.indexOf(firstWord) + firstWord.length).toBeGreaterThan(budget);
  }
}

describe("a studio name longer than the budget is cut cleanly, never dropped", () => {
  it.each(Object.entries(NAMES))("%s, at the 24-character budget", (_k, name) => {
    checkCut(name, smsStudioLabel(name, BUDGET, "Your clinic"), BUDGET);
  });

  it("a single 40-character word is cut mid-word to exactly the budget", () => {
    expect(smsStudioLabel(NAMES["one 40-character word"], BUDGET, "Your clinic")).toBe(NAMES["one 40-character word"].slice(0, BUDGET));
  });

  it("a separator before the word cut never leaves the label empty", () => {
    expect(smsStudioLabel("& Electrolysisandlaserhairremovalstudio", BUDGET, "Your clinic")).toBe("& Electrolysisandlaserha");
    expect(smsStudioLabel("Laser & Coooooooooooooooooooooooooooooo", BUDGET, "Your clinic")).toBe("Laser");
  });

  it.each(Object.entries(NAMES))("%s, inside every short-link template at its own worst-case budget", (_k, name) => {
    const at = new Date("2026-09-30T16:30:00Z");
    const tz = "America/Argentina/ComodRivadavia";
    const texts = [
      templates.buildBookingConfirmationSms({ studioName: name, startsAt: at, timezone: tz, intakeUrl: LONG, manageUrl: LONG, shortUrl: SHORT }),
      templates.build2hReminderSms({ studioName: name, startsAt: at, timezone: tz, intakeUrl: LONG, manageUrl: LONG, shortUrl: SHORT }),
      templates.buildWaitlistInvitationSms({ studioName: name, invitationUrl: LONG, expiresAtLabel: "x", shortUrl: SHORT, shortExpiresAtLabel: invitationSmsDeadlineLabel(at, tz) }),
    ];
    for (const text of texts) {
      const label = text.split(/: booked |: today at | waitlist: book by /)[0];
      checkCut(name, label, null);
    }
    const r24 = templates.build24hReminderSms({ studioName: name, startsAt: at, timezone: tz, intakeUrl: LONG, manageUrl: LONG, shortUrl: SHORT });
    checkCut(name, r24.slice("Reminder: ".length, r24.indexOf(", ", "Reminder: ".length)), null);
  });

  it("a cut never ends on a dangling connector word or an unmatched open bracket", () => {
    expect(smsStudioLabel("Physiotherapy and Massage Therapy Clinic", BUDGET, "Your clinic")).toBe("Physiotherapy");
    expect(smsStudioLabel("Yoga (Downtown Toronto Waterfront) Studio", BUDGET, "Your clinic")).toBe("Yoga");
    expect(smsStudioLabel("Yoga (Downtown Toronto) Studio", BUDGET, "Your clinic")).toBe("Yoga (Downtown Toronto)");
    expect(smsStudioLabel("Skin Clinic of the Greater Toronto Area", BUDGET, "Your clinic")).toBe("Skin Clinic");
    expect(smsStudioLabel("Laser & Skin & Massage Centre Ltd", BUDGET, "Your clinic")).toBe("Laser & Skin & Massage");
    expect(smsStudioLabel("Yoga [Downtown] Studio and Spa Centre", BUDGET, "Your clinic")).toBe("Yoga [Downtown] Studio");
    expect(smsStudioLabel("Physiotherapy and Spa", BUDGET, "Your clinic")).toBe("Physiotherapy and Spa");
  });

  it.each([
    ["Wellness Centre for Women and Men", 24, "Wellness Centre"],
    ["Physiotherapy in Motion Downtown", 20, "Physiotherapy"],
    ["Physiotherapy in Motion Downtown", 24, "Physiotherapy in Motion"],
    ["Clinique de physiotherapie de Montreal Est", 24, "Clinique"],
    ["Clinique de physiotherapie de Montreal Est", 32, "Clinique de physiotherapie"],
    ['Skin Clinic "Best" Massage Therapy', 24, 'Skin Clinic "Best"'],
    ['Skin Clinic "Best Massage" Therapy', 24, "Skin Clinic"],
    ["Laser {Downtown Toronto West} Studio", 24, "Laser"],
    ["Mind-Body-Spirit-Wellness-Centre", 24, "Mind-Body-Spirit"],
    ["Electrolysis Laser Spa Toronto", 22, "Electrolysis Laser Spa"],
    ["Electrolysis Clinic MD Toronto", 22, "Electrolysis Clinic MD"],
    ["Electrolysisandlaserhairremoval Studio", 24, "Electrolysisandlaserhair"],
    ["Physiotherapy and Massage Therapy Clinic", 24, "Physiotherapy"],
    ["Yoga (Downtown Toronto Waterfront) Studio", 24, "Yoga"],
    ["Skin Clinic of the Greater Toronto Area", 24, "Skin Clinic"],
  ] as const)("%j at %i keeps %j", (name, budget, expected) => {
    expect(smsStudioLabel(name, budget, "Your clinic")).toBe(expected);
  });

  it("at every budget, a cut never ends on a short lowercase word, an open bracket or quote, a separator or a hyphen", () => {
    const names = [
      "Wellness Centre for Women and Men", "Physiotherapy in Motion Downtown", "Clinique de physiotherapie de Montreal Est",
      'Skin Clinic "Best Massage" Therapy', "Laser {Downtown Toronto West} Studio", "Mind-Body-Spirit-Wellness-Centre",
      "Yoga [Downtown] Studio and Spa Centre", "La Clinique du Laser et de la Peau a Quebec", ...Object.values(NAMES),
    ];
    const bad: string[] = [];
    for (const name of names) for (let budget = 8; budget <= 40; budget++) {
      const label = smsStudioLabel(name, budget, "Your clinic");
      const last = label.split(/[ -]/).at(-1)!;
      const multiToken = /[ -]/.test(label);
      const opens = [...label].filter((c) => "([{".includes(c)).length - [...label].filter((c) => ")]}".includes(c)).length;
      const quotes = [...label].filter((c) => c === '"').length;
      if (label === "Your clinic" || label.length === 0) bad.push(`${name} @${budget}: dropped`);
      if (/[ ,&+:;/\\|([{<_~*#=-]$/.test(label)) bad.push(`${name} @${budget}: trailing separator "${label}"`);
      if (multiToken && /^(?:\p{Ll}{1,3}|&)$/u.test(last)) bad.push(`${name} @${budget}: dangling "${label}"`);
      if (multiToken && (opens > 0 || quotes % 2 === 1)) bad.push(`${name} @${budget}: unmatched opener "${label}"`);
    }
    expect(bad).toEqual([]);
  });

  it("trimming a connector never empties a name", () => {
    expect(smsStudioLabel("The Electrolysisandlaserhairremovalstudio", BUDGET, "Your clinic")).toBe("The");
    expect(smsStudioLabel("(Electrolysisandlaserhairremovalstudio)", BUDGET, "Your clinic")).toBe("(Electrolysisandlaserhai");
  });

  it("only a name with no letter or digit GSM-7 can carry falls back to the studio-neutral label", () => {
    expect(smsStudioLabel("Студия Анна", BUDGET, "Your clinic")).toBe("Your clinic");
    expect(smsStudioLabel("Студия Anna", BUDGET, "Your clinic")).toBe("Anna");
    expect(smsStudioLabel("", BUDGET, "Your clinic")).toBe("Your clinic");
  });
});
