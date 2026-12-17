import { afterEach, describe, expect, it } from "vitest";
import { renderPreview } from "@/lib/email/render/preview";

const studio = (timezone: string) => ({ name: "Northside Electrolysis", timezone, address: null, contactEmail: null });
const preview = (timezone: string, now: Date) =>
  renderPreview({ templateKey: "appointment_reminder", designKey: "hone_default", source: "studio", studio: studio(timezone), test: false, assetOrigin: null, now });

describe("preview times follow the studio's zone, never the server's", () => {
  const saved = process.env.TZ;
  afterEach(() => {
    if (saved === undefined) delete process.env.TZ;
    else process.env.TZ = saved;
  });

  it.each([
    ["Asia/Dhaka", "America/Toronto", new Date("2026-01-12T15:00:00Z"), "EST"],
    ["Pacific/Auckland", "America/Toronto", new Date("2026-07-12T15:00:00Z"), "EDT"],
    ["America/Los_Angeles", "Etc/GMT-6", new Date("2026-01-12T03:00:00Z"), "GMT+6"],
    ["America/Toronto", "Asia/Karachi", new Date("2026-01-12T04:00:00Z"), "Karachi time"],
    ["UTC", "America/Argentina/Buenos_Aires", new Date("2026-01-12T12:00:00Z"), "Buenos Aires time"],
  ])("server TZ %s, studio %s", (serverTz, studioTz, now, zone) => {
    process.env.TZ = serverTz;
    const { text } = preview(studioTz, now);
    expect(text).toMatch(new RegExp(`\\b2:30\\s?PM ${zone.replace("+", "\\+")}\\b`, "i"));
  });
});
