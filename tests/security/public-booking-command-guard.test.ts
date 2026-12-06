import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const ROUTE = "app/book/[slug]/actions.ts";
const SRC = readFileSync(ROUTE, "utf8");
const CODE = SRC.split("\n")
  .filter((l) => !l.trim().startsWith("//"))
  .join("\n");

describe("public booking route — no direct appointment creation", () => {
  it("performs NO direct DML against appointments", () => {
    const literal = [...CODE.matchAll(/\.from\(\s*["']appointments["']\s*\)/g)];
    for (const m of literal) {
      const chain = CODE.slice(m.index ?? 0, (m.index ?? 0) + 400);
      expect(
        /\.(insert|update|upsert|delete)\s*\(/.test(chain),
        "the public route may READ appointments but must never write them",
      ).toBe(false);
    }
  });

  it("performs NO direct DML against appointment_audit — the command owns it", () => {
    expect(CODE).not.toMatch(/\.from\(\s*["']appointment_audit["']\s*\)/);
  });

  it("creates the appointment through create_public_appointment", () => {
    expect(CODE).toMatch(/rpc\(\s*\n?\s*"create_public_appointment"/);
  });

  it("commits an INVITATION booking through 0195, never through a hand-rolled pair", () => {
    expect(CODE).toMatch(/rpc\(\s*\n?\s*"create_waitlist_public_appointment"/);

    expect(CODE).not.toContain("recordInvitationConversion(");
    expect(CODE).not.toContain("record_new_client_waitlist_conversion");
  });

  it("passes only server-prepared identifiers to the command", () => {
    const declared = CODE.indexOf("const commitArgs = {");
    expect(declared, "the shared argument literal was renamed or removed").toBeGreaterThan(0);
    const args = CODE.slice(declared, CODE.indexOf("};", declared) + 2);
    expect(args).toContain("p_service_id");
    expect(args).toContain("p_starts_at");
    expect(args).toContain("p_studio_id: studio.id");
    for (const forbidden of [
      "p_duration",
      "p_ends_at",
      "p_status",
      "p_practitioner",
      "p_allow_outside",
      "p_capacity",
      "p_details",
    ]) {
      expect(args, `must not pass ${forbidden}`).not.toContain(forbidden);
    }

    const waitlistLiteral = CODE.slice(CODE.indexOf('"create_waitlist_public_appointment"'));
    const waitlistBody = waitlistLiteral.slice(0, waitlistLiteral.indexOf("})") + 2);
    expect(waitlistBody).toContain("...commitArgs");
    for (const forbidden of [
      "p_duration",
      "p_ends_at",
      "p_status",
      "p_practitioner",
      "p_allow_outside",
      "p_capacity",
      "p_details",
    ]) {
      expect(waitlistBody, `0195 call must not pass ${forbidden}`).not.toContain(forbidden);
    }

    const waitlistCall = CODE.slice(CODE.indexOf('"create_waitlist_public_appointment"'));
    const waitlistArgs = waitlistCall.slice(0, waitlistCall.indexOf("})") + 2);
    expect(waitlistArgs).toContain("p_entry_id: atomicEntryId");
    expect(waitlistArgs).not.toMatch(/p_entry_id:\s*(fd|form|body|params|searchParams|input)/);
  });

  it("never sends a confirmation before the command has confirmed success", () => {
    const created = CODE.indexOf('"create_public_appointment"');
    const send = CODE.indexOf("sendBookingConfirmationToClient({");
    const sms = CODE.indexOf("sendBookingConfirmationSmsToClient({");
    expect(created).toBeGreaterThan(-1);
    expect(send, "confirmation email call must follow the command").toBeGreaterThan(created);
    expect(sms, "confirmation SMS call must follow the command").toBeGreaterThan(created);
  });

  it("maps command refusals to safe copy, never to a raw code or SQLSTATE", () => {
    expect(CODE).toContain(
      'error: "That time is no longer available. Please choose another time."',
    );
    expect(CODE).toContain("PUBLIC_BOOKING_GENERIC_ERROR");
    expect(CODE).not.toMatch(/error:\s*`[^`]*\$\{commandResult\}/);
    expect(CODE).not.toMatch(/error:\s*commandResult/);
  });
});

describe("authoritative practitioner — no stale pre-command owner", () => {
  it("does NOT fetch a practitioner before the command", () => {
    const beforeRpc = CODE.slice(0, CODE.indexOf('"create_public_appointment"'));
    expect(
      beforeRpc,
      "no practitioners lookup may precede the command",
    ).not.toMatch(/\.from\(\s*["']practitioners["']\s*\)/);
  });

  it("resolves the practitioner from the command's returned id, scoped to the studio", () => {
    expect(CODE).toMatch(/commandRow\?\.practitioner_id/);
    const after = CODE.slice(CODE.indexOf("assignedPractitionerId"));
    expect(after).toMatch(/\.from\(\s*["']practitioners["']\s*\)/);
    expect(after).toMatch(/\.eq\("id", assignedPractitionerId\)/);
    expect(after).toMatch(/\.eq\("studio_id", studio\.id\)/);
    const lookup = after.slice(0, after.indexOf("maybeSingle()"));
    expect(lookup).not.toContain('.eq("role", "owner")');
    expect(lookup).not.toContain('.eq("active", true)');
  });

  it("every practitioner-specific side effect uses the authoritative record", () => {
    expect(CODE).toMatch(/practitionerId: assignedPractitionerId/);
    expect(CODE).toMatch(/practitionerEmail: assignedPractitioner\.email/);
    expect(CODE).toMatch(/assignedPractitioner\?\.email &&/);
    const codeNoComments = CODE.split("\n")
      .filter((l) => !l.trim().startsWith("//"))
      .join("\n");
    expect(codeNoComments).not.toMatch(/\bowner\?\./);
    expect(codeNoComments).not.toMatch(/\bowner\.\w/);
  });

  it("a null or unresolved practitioner falls back to the studio name, not a stale record", () => {
    expect(CODE).toMatch(
      /clientFacingPractitionerName\(assignedPractitioner\)\s*\?\?\s*studio\.name/,
    );
    expect(CODE).toMatch(/public_booking_practitioner_lookup_failed/);
  });

  it("the client confirmation is NOT gated on the practitioner lookup succeeding", () => {
    const conf = CODE.indexOf("if (studio.send_confirmation_emails)");
    expect(conf).toBeGreaterThan(-1);
    const guard = CODE.slice(conf, conf + 60);
    expect(guard).not.toContain("assignedPractitioner");
    expect(guard).not.toContain("created &&");
  });
});

describe("policy split — what the command does NOT enforce", () => {
  it("the new-client consultation restriction stays in the action, BEFORE the command", () => {
    const gate = CODE.indexOf("isBookableByNewClient(service)");
    const rpc = CODE.indexOf('"create_public_appointment"');
    expect(gate, "the consultation gate must exist").toBeGreaterThan(-1);
    expect(gate, "and must precede the command").toBeLessThan(rpc);
  });

  it("NON-VACUITY — the pin can tell a present gate from an absent one", () => {
    expect(CODE.indexOf("isNotARealPredicate(service)")).toBe(-1);
  });

  it("the consultation gate is not conditioned on invitation state", () => {
    const gate = CODE.indexOf("isBookableByNewClient(service)");
    const line = CODE.slice(CODE.lastIndexOf("\n", gate) + 1, CODE.indexOf("\n", gate));
    expect(line).toContain('clientType === "new"');
    expect(line).not.toContain("invitation");
    expect(line).not.toContain("Auth");
  });

  it("does not pass client_type to the command", () => {
    const call = CODE.slice(CODE.indexOf('"create_public_appointment"'));
    const args = call.slice(0, call.indexOf("},") + 1);
    expect(args).not.toContain("client_type");
    expect(args).not.toContain("clientType");
  });
});

describe("the parity harness stays runnable on the CI Node version", () => {
  const PARITY = readFileSync("tests/db/public-booking-slot-parity.db.test.ts", "utf8");

  it("does not construct a full supabase-js client", () => {
    expect(PARITY).not.toMatch(/^import \{[^}]*\bcreateClient\b[^}]*\} from "@supabase\/supabase-js"/m);
    expect(PARITY).toMatch(/import \{ PostgrestClient \} from "@supabase\/postgrest-js"/);
  });

  it("imports SupabaseClient as a TYPE only, so nothing is loaded at runtime", () => {
    const valueImport = /^import\s+(?!type\b)[^;]*from "@supabase\/supabase-js"/m;
    expect(PARITY).not.toMatch(valueImport);
  });
});
