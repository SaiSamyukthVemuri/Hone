import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// HON-93 / 0428 (Privacy addendum D.3). A waitlist re-consent lifts a STOP for WAITLIST texts only. It must never reach the appointment
// texts' verdict, and its SQL is called from one store. This pins who may import the lift and the store.

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (name === "node_modules" || name === ".next") return [];
    if (statSync(path).isDirectory()) return files(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}
const all = [...files("app"), ...files("lib"), ...files("components")].map((path) => ({ path, text: readFileSync(path, "utf8") }));
const importers = (mod: string) =>
  all.filter((f) => f.text.includes(`from "@/lib/${mod}"`) || f.text.includes(`from "../${mod.split("/").pop()}"`)).map((f) => f.path).sort();

describe("the waitlist re-consent stays on the waitlist", () => {
  it("the 0428 functions are named only in the store", () => {
    const names = /["'](waitlist_sms_reconsent_entry|waitlist_sms_reconsent_state|begin_waitlist_sms_reconsent|record_waitlist_sms_reconsent)["']/;
    expect(all.filter((f) => names.test(f.text)).map((f) => f.path)).toEqual(["lib/sms/waitlist-reconsent-store.ts"]);
  });

  it("the store is imported only by the waitlist send paths and the re-consent logic", () => {
    expect(importers("sms/waitlist-reconsent-store")).toEqual([
      "lib/waitlist/delivery/join-ack-sms.ts",
      "lib/waitlist/delivery/sms.ts",
      "lib/waitlist/sms-reconsent.ts",
    ]);
  });

  it("the re-consent logic is imported only by its page, its actions and the two waitlist emails", () => {
    expect(importers("waitlist/sms-reconsent")).toEqual([
      "app/book/[slug]/waitlist-actions.ts",
      "app/waitlist-texts/[token]/WaitlistTextsForm.tsx",
      "app/waitlist-texts/[token]/actions.ts",
      "app/waitlist-texts/[token]/page.tsx",
      "lib/waitlist/invite-to-book-adapter.ts",
    ]);
  });

  it("no appointment-text code passes a lift to the phone-wide suppression read", () => {
    const appointment = all.filter((f) => /lib\/sms\/|app\/api\/|lib\/appointments?\//.test(f.path) && !f.path.startsWith("lib/sms/waitlist-reconsent"));
    const withLift = appointment.filter((f) => /lookupPhoneWideSuppression\([^)]*\{\s*assessLift\b/.test(f.text)).map((f) => f.path);
    expect(withLift).toEqual([]);
    const waitlist = all.filter((f) => /lookupPhoneWideSuppression\([^)]*\{\s*assessLift\b/.test(f.text)).map((f) => f.path).sort();
    expect(waitlist).toEqual(["lib/waitlist/delivery/join-ack-sms.ts", "lib/waitlist/delivery/sms.ts"]);
  });
});
