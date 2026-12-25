import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { sendMissedAppointmentEmailOnMark } from "@/app/(app)/calendar/missed-appointment-send";
import { noShowEmailFlagOn } from "@/lib/email/no-show-email-flag";
import { SENDABLE_TEMPLATE_KEYS, TEMPLATES, type TemplateKey } from "@/lib/email/render/registry";
import { NO_AFTERCARE_OVERRIDES, resolveVisitAftercare } from "@/lib/postcare/visit-aftercare";
import { STUDIO_SETTINGS } from "@/lib/studio/settings";

// Every client message this release adds, and the switch that keeps it off. Studio wording in today's emails is covered
// path by path in send-paths-capture.test.ts and send-resolver.test.ts.
function sources(dir: string): { file: string; text: string }[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const file = join(dir, e.name);
    if (e.isDirectory()) return sources(file);
    return /\.tsx?$/.test(e.name) ? [{ file, text: readFileSync(file, "utf8") }] : [];
  });
}
const SOURCES = [...sources("app"), ...sources("lib")];
const sentKeys = () => new Set(SOURCES.flatMap(({ text }) => [...text.matchAll(/templateKey: "([a-z_]+)"/g)].map((m) => m[1])));

describe("new client messages are off by default", () => {
  it("templates marked not sent yet have no send path", () => {
    const sent = sentKeys();
    expect(sent.has("booking_confirmation"), "the scan finds real send paths").toBe(true);
    const unsent = (Object.keys(TEMPLATES) as TemplateKey[]).filter((k) => TEMPLATES[k].notSentYet);
    expect(unsent.sort()).toEqual(["client_cancel_confirmation", "postcare_aftercare", "refund_confirmation", "waitlist_invitation_reminder", "waitlist_invitation_withdrawn"]);
    expect(unsent.filter((k) => sent.has(k))).toEqual([]);
  });

  it("the list the editor reads is exactly the templates a send path uses", () => {
    expect([...sentKeys()].sort()).toEqual([...SENDABLE_TEMPLATE_KEYS].sort());
  });

  it("the missed-appointment email needs an operator switch and the studio's own setting, both off", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    expect(noShowEmailFlagOn({})).toBe(false);
    expect(STUDIO_SETTINGS.send_no_show_followup.default).toBe(false);
    const from = vi.fn();
    const send = vi.fn();
    expect(await sendMissedAppointmentEmailOnMark({ from } as never, "a-1", "s-1", { env: {}, send })).toBe("skipped_flag");
    expect(from).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("studio wording needs an activation the migration leaves empty and no application code can write", () => {
    const sql = readFileSync("supabase/migrations/0506_studio_email_templates.sql", "utf8");
    expect(sql).toMatch(/add column email_templates_activated_at timestamptz;/);
    const switchers = SOURCES.filter(({ text }) => /set_studio_email_templates_activation|email_templates_activated_at"?\]?\s*[:=]\s*(?!=|string)/.test(text)).map((s) => s.file);
    expect(switchers).toEqual([]);
  });

  it("per-service and per-visit aftercare add no automatic send: the columns start empty and empty follows the studio", () => {
    const sql = readFileSync("supabase/migrations/0511_aftercare_per_service_and_visit.sql", "utf8");
    expect(sql).toMatch(/add column postcare_auto_send boolean;/);
    expect(resolveVisitAftercare({ aftercareText: "Care.", deliveryMode: "manual" }, NO_AFTERCARE_OVERRIDES)).toEqual({ aftercareText: "Care.", deliveryMode: "manual" });
  });
});
