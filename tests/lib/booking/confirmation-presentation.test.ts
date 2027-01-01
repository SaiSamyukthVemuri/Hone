import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildBookingConfirmationCopy,
  type ConfirmationEmailStatus,
  smsConsentConfirmationLine,
  SMS_CONSENT_NOT_SAVED_LINE,
} from "@/lib/booking/confirmation-presentation";
const EMAIL = "booker@example.test";
const ALL: ConfirmationEmailStatus[] = ["sent", "failed", "disabled"];
const ALL_ON = { cancellation: true, reschedule: true, manageLink: true } as const;
describe("buildBookingConfirmationCopy — invariants across every status", () => {
  it("always offers a management action, whatever the provider did", () => {
    for (const emailStatus of ALL) {
      const copy = buildBookingConfirmationCopy({ emailStatus, email: EMAIL, selfService: ALL_ON });
      expect(copy.manageLabel, `manageLabel missing for ${emailStatus}`).toBeTruthy();
      expect(copy.manageLabel).toBe("Manage booking");
    }
  });
  it("always produces at least one next-step line", () => {
    for (const emailStatus of ALL) {
      const copy = buildBookingConfirmationCopy({ emailStatus, email: EMAIL, selfService: ALL_ON });
      expect(copy.steps.length, emailStatus).toBeGreaterThan(0);
      for (const step of copy.steps) {
        expect(step.trim(), `${emailStatus} produced a blank step`).not.toBe("");
      }
    }
  });
  it("claims delivery in EXACTLY ONE state — the one where the provider succeeded", () => {
    const claiming = ALL.filter(
      (emailStatus) =>
        buildBookingConfirmationCopy({ emailStatus, email: EMAIL, selfService: ALL_ON }).claimsEmailDelivered,
    );
    expect(claiming).toEqual(["sent"]);
  });
  it("only points at the email for management in that same state", () => {
    const pointing = ALL.filter(
      (emailStatus) =>
        buildBookingConfirmationCopy({ emailStatus, email: EMAIL, selfService: ALL_ON })
          .claimsEmailCarriesManagementLinks,
    );
    expect(pointing).toEqual(["sent"]);
  });
  it("never leaks a provider reason, status code or internal detail", () => {
    for (const emailStatus of ALL) {
      const joined = buildBookingConfirmationCopy({ emailStatus, email: EMAIL, selfService: ALL_ON })
        .steps.join(" ")
        .toLowerCase();
      for (const forbidden of [
        "resend",
        "twilio",
        "smtp",
        "provider",
        "error",
        "exception",
        "retryable",
        "500",
        "429",
      ]) {
        expect(joined, `${emailStatus} copy leaks "${forbidden}"`).not.toContain(forbidden);
      }
    }
  });
});
describe("buildBookingConfirmationCopy — sent", () => {
  const copy = buildBookingConfirmationCopy({ emailStatus: "sent", email: EMAIL, selfService: ALL_ON });
  it("names the address it actually delivered to", () => {
    expect(copy.steps.join(" ")).toContain(EMAIL);
  });
  it("may say the email carries the cancel/reschedule links", () => {
    expect(copy.claimsEmailDelivered).toBe(true);
    expect(copy.claimsEmailCarriesManagementLinks).toBe(true);
    expect(copy.steps.join(" ").toLowerCase()).toMatch(/cancel or reschedule/);
  });
  it("does not nag the client to save the link — they have a durable copy", () => {
    expect(copy.urgesSavingLink).toBe(false);
  });
});
describe("buildBookingConfirmationCopy — failed", () => {
  const copy = buildBookingConfirmationCopy({ emailStatus: "failed", email: EMAIL, selfService: ALL_ON });
  it("does NOT claim the confirmation was sent", () => {
    expect(copy.claimsEmailDelivered).toBe(false);
    const joined = copy.steps.join(" ");
    expect(joined).not.toMatch(/^We sent a confirmation to/);
    expect(joined).not.toMatch(/We sent a confirmation to/);
  });
  it("does NOT tell the client their management links are in the email", () => {
    expect(copy.claimsEmailCarriesManagementLinks).toBe(false);
    expect(copy.steps.join(" ")).not.toMatch(
      /email includes links to cancel or reschedule/,
    );
  });
  it("points the client at the in-band link instead, and asks them to keep it", () => {
    expect(copy.urgesSavingLink).toBe(true);
    expect(copy.steps.join(" ")).toContain("Manage booking");
  });
  it("is honest that delivery is UNCONFIRMED rather than asserting failure to the client", () => {
    expect(copy.steps.join(" ").toLowerCase()).toMatch(/couldn’t confirm|couldn't confirm/);
  });
});
describe("buildBookingConfirmationCopy — disabled", () => {
  const copy = buildBookingConfirmationCopy({ emailStatus: "disabled", email: EMAIL, selfService: ALL_ON });
  it("does not mention a confirmation email at all — nothing was attempted", () => {
    expect(copy.claimsEmailDelivered).toBe(false);
    expect(copy.claimsEmailCarriesManagementLinks).toBe(false);
    const joined = copy.steps.join(" ").toLowerCase();
    expect(joined).not.toContain("confirmation email");
    expect(joined).not.toContain("we sent");
    expect(joined).not.toMatch(/sorry|unfortunately|couldn’t|couldn't/);
  });
  it("does not name the client's address, since nothing was sent to it", () => {
    expect(copy.steps.join(" ")).not.toContain(EMAIL);
  });
  it("still routes the client to the in-band management link", () => {
    expect(copy.urgesSavingLink).toBe(true);
    expect(copy.steps.join(" ")).toContain("Manage booking");
  });
});
describe("buildBookingConfirmationCopy — studio self-service (HON-47)", () => {
  const STATUSES = ["sent", "failed", "disabled"] as const;
  const BOOL = [true, false] as const;
  const EMAIL = "client@example.test";
  const text = (steps: string[]) => steps.join("\n");
  it("selfService is REQUIRED: no optional parameter, no permissive default, and every caller passes it", () => {
    const lib = readFileSync(join(process.cwd(), "lib/booking/confirmation-presentation.ts"), "utf8");
    expect(lib).toMatch(/\n  selfService: ConfirmationSelfService;\n\}\): BookingConfirmationCopy/);
    expect(lib).not.toMatch(/ALL_SELF_SERVICE|selfService\?:|selfService \?\?/);
    const callers = ["app/book/[slug]/PublicBookForm.tsx", "app/portal/PortalRebookCard.tsx"];
    for (const file of callers) {
      const src = readFileSync(join(process.cwd(), file), "utf8");
      const calls = [...src.matchAll(/buildBookingConfirmationCopy\(\{([\s\S]*?)\n\s*\}\);/g)];
      expect(calls.length, file).toBeGreaterThan(0);
      for (const c of calls) expect(c[1], file).toContain("selfService");
    }
    const found = execFileSync("grep", ["-rl", "buildBookingConfirmationCopy(", "app", "lib", "components"], { encoding: "utf8" })
      .split("\n").filter(Boolean).filter((f) => f !== "lib/booking/confirmation-presentation.ts").sort();
    expect(found).toEqual(callers.map((c) => c).sort());
  });
  it.each(STATUSES)("%s: cancel x reschedule x manage link — the text names only what is offered", (emailStatus) => {
    for (const cancellation of BOOL) {
      for (const reschedule of BOOL) {
        for (const manageLink of BOOL) {
          const label = `${emailStatus} c=${cancellation} r=${reschedule} m=${manageLink}`;
          const copy = buildBookingConfirmationCopy({
            emailStatus,
            email: EMAIL,
            selfService: { cancellation, reschedule, manageLink },
          });
          const t = text(copy.steps);
          expect(/cancel/i.test(t), `${label} cancel`).toBe(cancellation && (emailStatus === "sent" || manageLink));
          expect(/reschedule/i.test(t), `${label} reschedule`).toBe(reschedule && (emailStatus === "sent" || manageLink));
          expect(t.includes("Manage booking below"), `${label} button`).toBe(emailStatus !== "sent" && manageLink);
          expect(copy.urgesSavingLink, `${label} save`).toBe(emailStatus !== "sent" && manageLink);
          expect(copy.claimsEmailCarriesManagementLinks, `${label} claim`).toBe(
            emailStatus === "sent" && (cancellation || reschedule),
          );
          expect(copy.steps.length).toBeGreaterThan(0);
          expect(copy.steps.every((l) => l.trim().length > 0)).toBe(true);
        }
      }
    }
  });
  it("everything off: the copy says nothing about links, buttons or saving", () => {
    for (const emailStatus of STATUSES) {
      const c = buildBookingConfirmationCopy({
        emailStatus, email: EMAIL, selfService: { cancellation: false, reschedule: false, manageLink: false },
      });
      const t = text(c.steps);
      expect(/Manage booking|bookmark|cancel|reschedule/i.test(t)).toBe(false);
      expect(c.urgesSavingLink).toBe(false);
    }
  });
  it("the form passes the studio's flags and whether the button renders", () => {
    const src = readFileSync(join(process.cwd(), "app/book/[slug]/PublicBookForm.tsx"), "utf8");
    expect(src).toMatch(/selfService: \{\s*\.\.\.confirmation\.selfService,\s*manageLink: confirmation\.manageUrl !== null,\s*\}/);
    const actions = readFileSync(join(process.cwd(), "app/book/[slug]/actions.ts"), "utf8");
    expect(actions).toMatch(/selfService: \{\s*cancellation: clientSelfService\.cancellation,\s*reschedule: clientSelfService\.reschedule,\s*\}/);
  });
});
describe("0409: a ticked SMS box whose consent could not be saved (stale page, write failure)", () => {
  it("the confirmation says plainly that texts are not on and reminders come by email; nothing otherwise", () => {
    const line = smsConsentConfirmationLine(true);
    expect(line).toBe(SMS_CONSENT_NOT_SAVED_LINE);
    expect(line).toMatch(/couldn.t turn on text reminders/);
    expect(line).toMatch(/reminders will come by email/);
    expect(smsConsentConfirmationLine(false)).toBeNull();
  });
  it("the booking form snapshots the server's flag and renders the line in the confirmation's next steps", () => {
    const form = readFileSync("app/book/[slug]/PublicBookForm.tsx", "utf8");
    expect(form).toContain("smsConsentNotSaved: r.smsConsentNotSaved,");
    expect(form).toContain('<li data-testid="sms-consent-not-saved">{smsConsentConfirmationLine(confirmation.smsConsentNotSaved)}</li>');
    expect(form).not.toMatch(/text (reminders|messages) (are|were) (on|turned on)/i);
  });
});
