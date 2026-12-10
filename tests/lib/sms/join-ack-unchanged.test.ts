import { describe, expect, it } from "vitest";
import { buildWaitlistJoinAckSms } from "@/lib/sms/templates";

const MAIN_OUTPUT: ReadonlyArray<readonly [string, string]> = [
  ["", "Your clinic: you've joined our waitlist. We'll contact you when you're invited to book. Reply STOP to opt out."],
  ["Hone", "Hone: you've joined our waitlist. We'll contact you when you're invited to book. Reply STOP to opt out."],
  ["Smooth Skin Electrolysis Studio", "Smooth Skin Electrolysis Studio: you've joined our waitlist. We'll contact you when you're invited to book. Reply STOP to opt out."],
  ["Ça’va “Électrolyse” ✨ & Laser Hair Removal Clinic of Greater Saskatoon and Surrounding Area, Ltd.", "Ça'va \"Électrolyse\" & Laser Hair Removal Clinic of Greater: you've joined our waitlist. We'll contact you when you're invited to book. Reply STOP to opt out."],
  ["WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW", "WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW: you've joined our waitlist. We'll contact you when you're invited to book. Reply STOP to opt out."],
  ["Physiotherapy and Massage Therapy Clinic of the Greater Toronto Area", "Physiotherapy and Massage Therapy Clinic of the Greater: you've joined our waitlist. We'll contact you when you're invited to book. Reply STOP to opt out."],
  ["Yoga (Downtown Toronto) Studio and Wellness Centre Limited", "Yoga (Downtown Toronto) Studio and Wellness Centre Limited: you've joined our waitlist. We'll contact you when you're invited to book. Reply STOP to opt out."],
  ["& Electrolysisandlaserhairremovalstudio", "& Electrolysisandlaserhairremovalstudio: you've joined our waitlist. We'll contact you when you're invited to book. Reply STOP to opt out."],
  ["Laser & Coooooooooooooooooooooooooooooo", "Laser & Coooooooooooooooooooooooooooooo: you've joined our waitlist. We'll contact you when you're invited to book. Reply STOP to opt out."],
  ["Студия Анна", "Your clinic: you've joined our waitlist. We'll contact you when you're invited to book. Reply STOP to opt out."],
  ["Студия Anna", "Anna: you've joined our waitlist. We'll contact you when you're invited to book. Reply STOP to opt out."],
  ["Clínica Depilación Señora Muñoz y Asociados de Madrid", "Clinica Depilacion Señora Muñoz y Asociados de Madrid: you've joined our waitlist. We'll contact you when you're invited to book. Reply STOP to opt out."],
  ["  spaced   out  ", "spaced out: you've joined our waitlist. We'll contact you when you're invited to book. Reply STOP to opt out."],
];

describe("the waitlist join acknowledgement sends no short link, so it stays byte-identical to today's", () => {
  it.each(MAIN_OUTPUT)("%j", (studioName, today) => {
    expect(buildWaitlistJoinAckSms({ studioName })).toBe(today);
  });
});
