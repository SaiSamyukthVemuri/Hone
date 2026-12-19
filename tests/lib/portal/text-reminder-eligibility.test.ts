import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/sms/phone-suppression-lookup", () => ({ lookupPhoneWideSuppression: vi.fn() }));

import { lookupPhoneWideSuppression } from "@/lib/sms/phone-suppression-lookup";
import { TEXT_NOTICES, textReminderNotice } from "@/lib/portal/text-reminder-eligibility";

const admin = {} as SupabaseClient;
const consented = {
  phone: "+1 416 555 0100", sms_consent_at: "2026-01-01T00:00:00Z",
  sms_opted_out_at: null, sms_opt_out_source: null, archived_at: null,
};

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? sources(full) : /\.tsx?$/.test(name) ? [full] : [];
  });
}

describe("portal text reminder eligibility", () => {
  beforeEach(() => vi.mocked(lookupPhoneWideSuppression).mockReset());

  it("offers text reminders only to a consented, unsuppressed number", async () => {
    vi.mocked(lookupPhoneWideSuppression).mockResolvedValue({ ok: true, suppressed: false } as never);
    expect(await textReminderNotice(admin, consented)).toBe("");
  });

  it("never treats a reminder choice as consent", async () => {
    expect(await textReminderNotice(admin, { ...consented, sms_consent_at: null })).toBe(TEXT_NOTICES.unverified);
    expect(await textReminderNotice(admin, { ...consented, phone: null })).toBe(TEXT_NOTICES.unverified);
    expect(lookupPhoneWideSuppression).not.toHaveBeenCalled();
  });

  it("reports STOP and an unreadable suppression state", async () => {
    vi.mocked(lookupPhoneWideSuppression).mockResolvedValue({ ok: true, suppressed: true } as never);
    expect(await textReminderNotice(admin, consented)).toBe(TEXT_NOTICES.stopped);
    vi.mocked(lookupPhoneWideSuppression).mockResolvedValue({ ok: false } as never);
    expect(await textReminderNotice(admin, consented)).toBe(TEXT_NOTICES.unknown);
  });

  it("is the only portal module that reads text consent", () => {
    const owner = join("lib", "portal", "text-reminder-eligibility.ts");
    const consentImport = /(?:import|export)\s+([^;]*?)\s*from\s*"@\/lib\/(cron\/sms-reminder-eligibility|sms\/(?:phone-suppression-lookup|consent-[\w-]+|client-consent-state))"/g;
    // Security: only the booking's consent-ledger WRITE and its purpose list are exempt; any other name from these modules is a read.
    const writesOnly: Record<string, ReadonlySet<string>> = {
      "sms/consent-ledger-store": new Set(["recordSmsConsent"]),
      "sms/consent-ledger": new Set(["SMS_CONSENT_PURPOSES"]),
    };
    const readsConsent = (text: string) => [...text.matchAll(consentImport)].some(([, clause, path]) => {
      const named = /^\{([^}]*)\}$/.exec(clause.trim());
      if (!named) return true;
      const names = named[1].split(",").map((n) => n.trim().split(/\s+as\s+/)[0]).filter(Boolean);
      return names.some((n) => !writesOnly[path]?.has(n));
    });
    const readers = [...sources("app/portal"), ...sources("lib/portal")]
      .filter((file) => readsConsent(readFileSync(file, "utf8")));
    expect(readers).toEqual([owner]);
  });
});
