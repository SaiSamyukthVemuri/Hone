import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

// ===========================================================================
// The public booking route must create appointments ONLY through the reviewed
// command (migration 0170).
// ===========================================================================
//
// Before 0170 this route inserted the appointment itself and wrote its
// appointment_audit row in a SEPARATE statement whose error was discarded, so a
// confirmed public booking could exist with no audit trail — production carries
// exactly one such row.
//
// SCOPE HONESTY: this guard covers the PUBLIC BOOKING ROUTE only. Other narrow
// appointment writers still exist elsewhere (postcare email-state columns on the
// practitioner surface, the reschedule/cancel commands). Their migration is a
// later PR in the appointment-boundary train, and `authenticated` still holds
// direct appointment DML at the database layer. Nothing here should be read as
// "appointment direct DML is gone".

const ROUTE = "app/book/[slug]/actions.ts";
const SRC = readFileSync(ROUTE, "utf8");
const CODE = SRC.split("\n")
  .filter((l) => !l.trim().startsWith("//"))
  .join("\n");

describe("public booking route — no direct appointment creation", () => {
  it("performs NO direct DML against appointments", () => {
    // Both literal and variable table forms, matching the L18 lesson that a
    // `.from(variable)` writer hides from a literal-only scan.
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
    // WAIT-03. The invitation path composes appointment + audit + conversion in
    // ONE transaction. The guard widened rather than moved: both commands are
    // now named here, so removing either — or reintroducing a direct write
    // beside them — still fails.
    expect(CODE).toMatch(/rpc\(\s*\n?\s*"create_waitlist_public_appointment"/);

    // AND THE SECOND CONVERSION WRITER MUST STAY GONE. This route used to
    // record the conversion itself after the commit; 0195 owns it now, and two
    // writers for one fact is the defect this binding removed.
    expect(CODE).not.toContain("recordInvitationConversion(");
    expect(CODE).not.toContain("record_new_client_waitlist_conversion");
  });

  it("passes only server-prepared identifiers to the command", () => {
    // BOTH COMMANDS SHARE ONE ARGUMENT LITERAL, so this reads that literal
    // rather than slicing forward from a call site. Slicing from the call broke
    // the moment the arguments were hoisted to be shared — and it would have
    // gone on "passing" while inspecting `commitArgs)` and nothing else.
    const declared = CODE.indexOf("const commitArgs = {");
    expect(declared, "the shared argument literal was renamed or removed").toBeGreaterThan(0);
    const args = CODE.slice(declared, CODE.indexOf("};", declared) + 2);
    // Non-vacuity: a slice that found no arguments would satisfy every
    // "must not contain" below.
    expect(args).toContain("p_service_id");
    expect(args).toContain("p_starts_at");
    // The studio id is resolved from the slug server-side, never posted.
    expect(args).toContain("p_studio_id: studio.id");
    // No duration, end time, status, practitioner or override may be supplied.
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

    // AND THE SAME LIST OVER THE 0195 CALL'S OWN LITERAL. `commitArgs` is
    // SPREAD into it, so anything added beside the spread escaped a check that
    // only read the shared object — which is most of the argument surface on
    // the invitation path.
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

    // THE ONE EXTRA ARGUMENT 0195 TAKES, and where it may come from. The entry
    // id is the locked redemption's own answer; a browser-supplied one would
    // name somebody else's entry, which is the single failure this parameter
    // exists to make impossible.
    const waitlistCall = CODE.slice(CODE.indexOf('"create_waitlist_public_appointment"'));
    const waitlistArgs = waitlistCall.slice(0, waitlistCall.indexOf("})") + 2);
    expect(waitlistArgs).toContain("p_entry_id: atomicEntryId");
    expect(waitlistArgs).not.toMatch(/p_entry_id:\s*(fd|form|body|params|searchParams|input)/);
  });

  it("never sends a confirmation before the command has confirmed success", () => {
    // Match the CALL sites (`fn({`), not the import statements at the top.
    const created = CODE.indexOf('"create_public_appointment"');
    const send = CODE.indexOf("sendBookingConfirmationToClient({");
    const sms = CODE.indexOf("sendBookingConfirmationSmsToClient({");
    expect(created).toBeGreaterThan(-1);
    expect(send, "confirmation email call must follow the command").toBeGreaterThan(created);
    expect(sms, "confirmation SMS call must follow the command").toBeGreaterThan(created);
  });

  it("maps command refusals to safe copy, never to a raw code or SQLSTATE", () => {
    // The visitor-facing strings must be the existing constants/messages.
    expect(CODE).toContain(
      'error: "That time is no longer available. Please choose another time."',
    );
    expect(CODE).toContain("PUBLIC_BOOKING_GENERIC_ERROR");
    // A result code must never be interpolated into a visitor-facing string.
    expect(CODE).not.toMatch(/error:\s*`[^`]*\$\{commandResult\}/);
    expect(CODE).not.toMatch(/error:\s*commandResult/);
  });
});

describe("authoritative practitioner — no stale pre-command owner", () => {
  it("does NOT fetch a practitioner before the command", () => {
    // The pre-RPC "current active owner" lookup is gone. If it returns, an
    // ownership or activity change between the pre-fetch and the command's own
    // resolution would email and name the WRONG practitioner for an appointment
    // that committed to someone else.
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
    // Must NOT re-derive "the current active owner" as a substitute.
    const lookup = after.slice(0, after.indexOf("maybeSingle()"));
    expect(lookup).not.toContain('.eq("role", "owner")');
    expect(lookup).not.toContain('.eq("active", true)');
  });

  it("every practitioner-specific side effect uses the authoritative record", () => {
    expect(CODE).toMatch(/practitionerId: assignedPractitionerId/);
    // HON-146 (Sam, 5 Dec): the staff email goes to the authoritative record
    // first, then (No preference only) each active owner, one per person. The
    // owners are read AFTER the command committed, never fetched before it.
    expect(CODE).toMatch(/newBookingEmailRecipients\(assignedPractitioner, owners\)/);
    expect(CODE).toMatch(/practitionerEmail: recipient\.email/);
    expect(CODE.indexOf("loadActiveOwners(admin, studio.id)")).toBeGreaterThan(
      CODE.indexOf('admin.rpc("create_public_appointment", commitArgs)'),
    );
    expect(CODE.indexOf('admin.rpc("create_public_appointment", commitArgs)')).toBeGreaterThan(-1);
    // No `owner` identifier survives as a value anywhere.
    const codeNoComments = CODE.split("\n")
      .filter((l) => !l.trim().startsWith("//"))
      .join("\n");
    expect(codeNoComments).not.toMatch(/\bowner\?\./);
    expect(codeNoComments).not.toMatch(/\bowner\.\w/);
  });

  it("a null or unresolved practitioner falls back to the studio name, not a stale record", () => {
    // HON-48: the client-facing name never falls back to the practitioner's email.
    expect(CODE).toMatch(
      /clientFacingPractitionerName\(assignedPractitioner\)\s*\?\?\s*studio\.name/,
    );
    // The metadata failure is logged with a PII-safe payload and does not throw.
    expect(CODE).toMatch(/public_booking_practitioner_lookup_failed/);
  });

  it("the client confirmation is NOT gated on the practitioner lookup succeeding", () => {
    // Losing the confirmation email loses the only copy of the raw cancellation
    // token, so it must not depend on any post-commit read.
    const conf = CODE.indexOf("if (studio.send_confirmation_emails)");
    expect(conf).toBeGreaterThan(-1);
    const guard = CODE.slice(conf, conf + 60);
    expect(guard).not.toContain("assignedPractitioner");
    expect(guard).not.toContain("created &&");
  });
});

describe("policy split — what the command does NOT enforce", () => {
  it("the new-client consultation restriction stays in the action, BEFORE the command", () => {
    // The command never receives client_type, and the consultation rule is a
    // public-flow product policy rather than an appointment-table lineage fact.
    // It must therefore run before the RPC and must not be claimed as a DB
    // guarantee.
    //
    // WAIT-03 B3 renamed the predicate: `isConsultationService` -> the wider
    // `isBookableByNewClient`, which asks the same question plus `active`, so
    // the invitation route can ask it of a row it fetched itself instead of
    // restating "what counts as a consultation" a second time.
    //
    // PINNED BY CALL, NOT BY NAME ALONE. This guard was a bare
    // `indexOf("isConsultationService")` and would have been satisfied by the
    // word appearing anywhere the comment filter did not strip -- a string, an
    // import left behind after the guard itself was deleted. The `(` ties it to
    // an actual invocation.
    const gate = CODE.indexOf("isBookableByNewClient(service)");
    const rpc = CODE.indexOf('"create_public_appointment"');
    expect(gate, "the consultation gate must exist").toBeGreaterThan(-1);
    expect(gate, "and must precede the command").toBeLessThan(rpc);
  });

  it("NON-VACUITY — the pin can tell a present gate from an absent one", () => {
    // A predicate nobody calls here must NOT match, or the assertion above
    // would pass for any source at all.
    expect(CODE.indexOf("isNotARealPredicate(service)")).toBe(-1);
  });

  // The rule is a NEW-CLIENT rule, not an invitation-mode rule. WAIT-03 B3
  // considered and rejected an invitation-shaped bypass here: letting a scoped
  // invitation admit an arbitrary service would let an unconsulted new client
  // book a treatment, which is what the consultation-first rule exists to stop.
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
    // `createClient` from @supabase/supabase-js builds a RealtimeClient in its
    // constructor, which needs a native WebSocket. CI runs Node 20, which has
    // none, so the whole suite died at import there ("0 test") while passing on
    // a newer local Node. PostgrestClient satisfies getAvailableSlots, adds no
    // dependency and opens no socket.
    expect(PARITY).not.toMatch(/^import \{[^}]*\bcreateClient\b[^}]*\} from "@supabase\/supabase-js"/m);
    expect(PARITY).toMatch(/import \{ PostgrestClient \} from "@supabase\/postgrest-js"/);
  });

  it("imports SupabaseClient as a TYPE only, so nothing is loaded at runtime", () => {
    const valueImport = /^import\s+(?!type\b)[^;]*from "@supabase\/supabase-js"/m;
    expect(PARITY).not.toMatch(valueImport);
  });
});
