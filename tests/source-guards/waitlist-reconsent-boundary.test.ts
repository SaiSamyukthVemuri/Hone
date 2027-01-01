import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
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
  all.filter((f) => f.text.includes(`from "@/lib/${mod}"`)
    || f.text.includes(`from "../${basename(mod)}"`)
    || (dirname(f.path) === `lib/${dirname(mod)}` && f.text.includes(`from "./${basename(mod)}"`))
  ).map((f) => f.path).sort();
describe("the waitlist re-consent stays on the waitlist", () => {
  it("the 0428 functions are named only in the store (and the two readers in the not-applied list, which may only read them as absent)", () => {
    const names = /["'](waitlist_sms_reconsent_entry|waitlist_sms_reconsent_state|begin_waitlist_sms_reconsent|record_waitlist_sms_reconsent|record_waitlist_sms_email_only)["']/;
    expect(all.filter((f) => names.test(f.text)).map((f) => f.path).sort()).toEqual(["lib/sms/stack-objects.ts", "lib/sms/waitlist-reconsent-store.ts"]);
    const listed = /["'](begin_waitlist_sms_reconsent|record_waitlist_sms_reconsent|record_waitlist_sms_email_only)["']/;
    expect(listed.test(all.find((f) => f.path === "lib/sms/stack-objects.ts")!.text)).toBe(false);
  });
  it("the store is imported only by the waitlist send paths, START read-back, and re-consent logic", () => {
    expect(importers("sms/waitlist-reconsent-store")).toEqual([
      "lib/sms/start-reply-waitlist.ts",
      "lib/waitlist/delivery/join-ack-sms.ts",
      "lib/waitlist/delivery/sms.ts",
      "lib/waitlist/delivery/text-choice.ts",
      "lib/waitlist/sms-reconsent.ts",
    ]);
  });
  it("the re-consent logic is imported only by its page, its actions and the two waitlist emails", () => {
    expect(importers("waitlist/sms-reconsent")).toEqual([
      "app/book/[slug]/waitlist-actions.ts",
      "app/waitlist-texts/[token]/actions.ts",
      "app/waitlist-texts/[token]/page.tsx",
      "lib/waitlist/invite-to-book-adapter.ts",
    ]);
  });
  it("owner decision, 7 Dec 2026: nothing passes a lift to the suppression read; the waitlist sends read for their own sender (per number, owner decision, 11 Dec)", () => {
    expect(all.filter((f) => /assessLift|waitlistLiftReader|cleared_row_ids/.test(f.text)).map((f) => f.path)).toEqual([]);
    const waitlist = all.filter((f) => /scope: "waitlist_send",\s*sender: sender\.senderE164,/.test(f.text)).map((f) => f.path).sort();
    expect(waitlist).toEqual(["lib/waitlist/delivery/join-ack-sms.ts", "lib/waitlist/delivery/sms.ts"]);
  });
});
