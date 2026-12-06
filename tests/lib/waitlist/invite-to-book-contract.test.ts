import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { WAITLIST_ENTRY_STATUSES } from "@/lib/waitlist/admission-model";
import {
  draftToInviteInput,
  emptyDraft,
  validateDraft,
  type InviteDraft,
} from "@/lib/waitlist/b4-invitation-draft";
import {
  ADMIT_REFUSAL_PRESENTATION,
  type BookingScope,
  type InviteToBookInput,
  ADMIT_VOCABULARY_REVIEWED_AT,
  INTEGRATION_EXHAUSTIVENESS_OBLIGATION,
  INTEGRATION_INPUT_REVALIDATION_OBLIGATION,
  ADMIT_SERVER_REFUSALS,
  ADMIT_SERVER_SUCCESS,
  INVITE_TO_BOOK_FAILURES,
  NO_ADAPTER_BOUND,
  RESEND_MINTS_A_NEW_LINK,
  adapterMissingReason,
  admitResultToOutcome,
  invitationNoticeFor,
  PENDING_OWNER_REVIEW_COPY,
  isWireInstant,
  deliveryStateFrom,
  INVITATION_DELIVERY_COPY,
  INVITATION_DELIVERY_STATES,
  INDETERMINATE_ADMISSION,
  INDETERMINATE_ADMISSION_COPY,
  type DefiniteInviteToBookRefusal,
  type InvitationDeliveryState,
  type InvitationOutcome,
  type AdmitServerRefusal,
  type InviteToBookFailure,
} from "@/lib/waitlist/invite-to-book-contract";

const ROOT = process.cwd();

const MIGRATIONS = ["0188_new_client_waitlist_invitations", "0189_waitlist_invitation_wall_clock_expiry", "0190_waitlist_invitation_ttl_anchor"].map(
  (name) => readFileSync(join(ROOT, `supabase/migrations/${name}.sql`), "utf8"),
);

const ALL_SQL = MIGRATIONS.join("\n");

function functionBody(name: string): string {
  let found = "";
  for (const sql of MIGRATIONS) {
    const start = sql.indexOf(`create or replace function public.${name}(`);
    if (start === -1) continue;
    const end = sql.indexOf("\n$$;", start);
    found = sql.slice(start, end === -1 ? undefined : end);
  }
  if (!found) throw new Error(`no definition found for ${name}`);
  return found;
}

function resultCodes(name: string): string[] {
  const body = functionBody(name);
  return [
    ...[...body.matchAll(/return\s+'([a-z_]+)'/g)].map((m) => m[1]),
    ...[...body.matchAll(/'([a-z_]+)'::text/g)].map((m) => m[1]),
  ];
}

const COMMANDS = [
  "new_client_waitlist_resolve_owner",
  "claim_new_client_waitlist_entry",
  "issue_new_client_waitlist_invitation",
  "release_new_client_waitlist_entry",
  "requeue_new_client_waitlist_entry",
  "expire_new_client_waitlist_invitation",
  "remove_new_client_waitlist_entry",
] as const;

const SUCCESS_CODES = new Set([
  "ok",
  "owner",
  "claimed",
  "invited",
  "released",
  "requeued",
  "expired",
  "removed",
]);

function legalEdges(): Array<[string, string]> {
  const guard = ALL_SQL.slice(
    ALL_SQL.indexOf("v_legal := (old.status, new.status) in ("),
  );
  const list = guard.slice(0, guard.indexOf(");"));
  return [...list.matchAll(/\(\s*'(\w+)'\s*,\s*'(\w+)'\s*\)/g)].map((m) => [m[1], m[2]]);
}

function hops(from: string, to: string): number {
  const edges = legalEdges();
  const seen = new Set<string>();
  let frontier = [from];
  let distance = 0;
  while (frontier.length > 0 && distance <= WAITLIST_ENTRY_STATUSES.length) {
    const next: string[] = [];
    for (const node of frontier) {
      for (const [a, b] of edges) {
        if (a !== node) continue;
        if (b === to) return distance + 1;
        if (!seen.has(b)) {
          seen.add(b);
          next.push(b);
        }
      }
    }
    frontier = next;
    distance += 1;
  }
  return Number.POSITIVE_INFINITY;
}

describe("the transition table this contract is built on", () => {
  it("reads as the twelve edges 0188 declares", () => {
    const edges = legalEdges();
    expect(edges).toHaveLength(12);
    for (const [from, to] of edges) {
      expect(WAITLIST_ENTRY_STATUSES).toContain(from);
      expect(WAITLIST_ENTRY_STATUSES).toContain(to);
    }
  });
});

describe("every failure the adapter may report is one a command can produce", () => {
  it("covers each shipped refusal code", () => {
    const refusals = new Set<string>();
    for (const command of COMMANDS) {
      const codes = resultCodes(command);
      expect(codes.length, `${command} produced no result codes`).toBeGreaterThan(2);
      for (const code of codes) if (!SUCCESS_CODES.has(code)) refusals.add(code);
    }
    expect(refusals.size).toBeGreaterThan(8);

    const declared = new Set<string>(INVITE_TO_BOOK_FAILURES);
    const missing = [...refusals].filter((c) => !declared.has(c)).sort();
    expect(
      missing,
      "a shipped command can refuse with a code the adapter contract cannot carry",
    ).toEqual([]);
  });

  it("adds only codes no SHIPPED command can produce, and says why each exists", () => {
    const produced = new Set(COMMANDS.flatMap((c) => resultCodes(c)));
    const invented = INVITE_TO_BOOK_FAILURES.filter((c) => !produced.has(c)).sort();
    expect(invented).toEqual([
      "admission_round_full",
      "estimate_unreadable",
      "needs_estimate_confirmation",
      "no_admission_round",
      "no_capacity",
      "not_admissible",
      "not_yet_available",
      "pending_owner_review",
      "previously_declined",
      "scope_not_supported",
      "unavailable",
      "unknown_studio",
    ]);
  });

  it("never reports a success code as a failure", () => {
    for (const code of INVITE_TO_BOOK_FAILURES as ReadonlyArray<string>) {
      expect(SUCCESS_CODES.has(code), `"${code}" is a success code`).toBe(false);
    }
  });
});

describe("which adapter methods MUST be atomic, derived from the edge list", () => {
  it("invite-to-book is compound from `waiting` and single-hop from `claimed`", () => {
    expect(functionBody("issue_new_client_waitlist_invitation")).toContain("not_claimed");
    expect(hops("waiting", "invited")).toBe(2);
    expect(hops("claimed", "invited")).toBe(1);
  });

  it("returning an invited person to the queue is compound, because the edge does not exist", () => {
    expect(legalEdges()).not.toContainEqual(["invited", "waiting"]);
    expect(hops("invited", "waiting")).toBe(2);
    expect(hops("expired", "waiting")).toBe(1);
    expect(hops("released", "waiting")).toBe(1);
  });

  it("resending is the longest compound of them all", () => {
    expect(hops("invited", "invited")).toBe(4);
  });

  it("cancelling is a single hop, and is the only way to end a live invitation", () => {
    expect(hops("invited", "released")).toBe(1);
    expect(functionBody("expire_new_client_waitlist_invitation")).toContain("not_expired");
  });

  it("leaves converted and removed with no way back", () => {
    for (const terminal of ["converted", "removed"] as const) {
      const out = legalEdges().filter(([from]) => from === terminal);
      expect(out, `${terminal} must be terminal`).toEqual([]);
    }
  });
});

describe("resend cannot re-deliver the existing link, and the schema is why", () => {
  it("stores only the token's digest", () => {
    const table = ALL_SQL.slice(
      ALL_SQL.indexOf("create table if not exists public.new_client_waitlist_invitations"),
    );
    const columns = table.slice(0, table.indexOf("\n);"));
    expect(columns).toContain("token_hash");
    expect(/^\s*(raw_token|token)\s+text/m.test(columns)).toBe(false);
    expect(RESEND_MINTS_A_NEW_LINK).toMatch(/new booking link/i);
    expect(RESEND_MINTS_A_NEW_LINK).toMatch(/stops working/i);
  });

  it("mints the token in the issuing statement and returns it once", () => {
    const issue = functionBody("issue_new_client_waitlist_invitation");
    expect(issue).toContain("gen_random_bytes");
    expect(issue).toContain("digest");
    expect(issue).toMatch(/values[\s\S]*v_hash/);
  });
});

describe("the expiry bound the composer offers is the command's own", () => {
  it("refuses out of range rather than clamping", () => {
    const issue = functionBody("issue_new_client_waitlist_invitation");
    expect(issue).toContain("invalid_ttl");
    expect(issue).toMatch(/v_ttl\s*<\s*1\s*or\s*v_ttl\s*>\s*168/);
  });
});

describe("nothing here can be mistaken for a working adapter", () => {
  it("binds no adapter", () => {
    expect(NO_ADAPTER_BOUND).toBeNull();
  });

  it("explains an unwired control by naming that control", () => {
    const reason = adapterMissingReason("Return to waitlist");
    expect(reason).toContain("Return to waitlist");
    expect(reason.toLowerCase()).not.toContain("sending is not available");
  });

  it("keeps the failure list exhaustive at the type level", () => {
    const exhaustive: Record<InviteToBookFailure, true> = Object.fromEntries(
      INVITE_TO_BOOK_FAILURES.map((c) => [c, true]),
    ) as Record<InviteToBookFailure, true>;
    expect(Object.keys(exhaustive).sort()).toEqual([...INVITE_TO_BOOK_FAILURES].sort());
  });
});

const WIRE_INSTANT_SHAPE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|[+-]\d{2}:?\d{2})$/;

describe("the admission vocabulary this component was REVIEWED against", () => {
  const EXPECTED_ADMIT_RESULTS = {
    success: "admitted",
    own: ["unknown_studio", "not_found", "not_admissible", "no_capacity", "invalid_fit"],
    fromClaim: ["invalid_input", "not_found", "not_waiting"],
    fromIssueScoped: [
      "already_declined_offer",
      "invalid_scope_dates",
      "invalid_service",
      "invalid_weekdays",
      "no_round_open",
      "round_full",
      "unknown_studio",
    ],
    fromIssueScopedPassthrough: [
      "already_invited",
      "invalid_input",
      "invalid_ttl",
      "not_claimed",
      "not_found",
    ],
    fromOwnerReview0325: ["pending_owner_review"],
  } as const;

  const expectedRefusals = [
    ...new Set<string>([
      ...EXPECTED_ADMIT_RESULTS.own,
      ...EXPECTED_ADMIT_RESULTS.fromClaim,
      ...EXPECTED_ADMIT_RESULTS.fromIssueScoped,
      ...EXPECTED_ADMIT_RESULTS.fromIssueScopedPassthrough,
      ...EXPECTED_ADMIT_RESULTS.fromOwnerReview0325,
    ]),
  ].sort();

  it("types every refusal known at the reviewed #685 head", () => {
    expect(expectedRefusals.length).toBe(17);
    expect(EXPECTED_ADMIT_RESULTS.own.length).toBeLessThan(expectedRefusals.length);

    expect(ADMIT_SERVER_SUCCESS).toBe(EXPECTED_ADMIT_RESULTS.success);
    expect(
      [...ADMIT_SERVER_REFUSALS].sort(),
      "a refusal known at the reviewed #685 head is not represented",
    ).toEqual(expectedRefusals);

    expect(ADMIT_SERVER_REFUSALS).toContain("unknown_studio");
    expect(ADMIT_SERVER_REFUSALS).toContain("not_admissible");
  });

  it("carries the provenance a reviewer needs to check the snapshot", () => {
    expect(ADMIT_VOCABULARY_REVIEWED_AT).toBe(
      "519cfe6cf7e3281d4c445a35f34653c10b054100",
    );
    expect(ADMIT_VOCABULARY_REVIEWED_AT).toMatch(/^[0-9a-f]{40}$/);

    expect(INTEGRATION_EXHAUSTIVENESS_OBLIGATION).toMatch(/assembly time/i);
    expect(INTEGRATION_EXHAUSTIVENESS_OBLIGATION).toMatch(/unmapped current result is RED/i);

    expect(INTEGRATION_INPUT_REVALIDATION_OBLIGATION).toMatch(/re-validate/i);
    expect(INTEGRATION_INPUT_REVALIDATION_OBLIGATION).toMatch(/server-side/i);
    expect(INTEGRATION_INPUT_REVALIDATION_OBLIGATION).toMatch(
      /existence, tenancy and eligibility/i,
    );
  });

  it("gives every server result a presentation, and none of them success", () => {
    expect(Object.keys(ADMIT_REFUSAL_PRESENTATION).sort()).toEqual(expectedRefusals);

    for (const refusal of ADMIT_SERVER_REFUSALS) {
      const shown = ADMIT_REFUSAL_PRESENTATION[refusal];
      expect(
        INVITE_TO_BOOK_FAILURES as ReadonlyArray<string>,
        `${refusal} maps to a code outside the contract`,
      ).toContain(shown);

      const outcome = admitResultToOutcome(refusal, "2026-09-12T10:00:00.000Z", "accepted");
      expect(outcome.state, `${refusal} must never read as committed`).not.toBe("committed");
    }
  });

  it("types the two refusals integration found missing", () => {
    const unknownStudio: AdmitServerRefusal = "unknown_studio";
    const notAdmissible: AdmitServerRefusal = "not_admissible";
    expect(ADMIT_SERVER_REFUSALS).toContain(unknownStudio);
    expect(ADMIT_SERVER_REFUSALS).toContain(notAdmissible);
  });

  it("gives the two refusals integration found a DEFINITE code, not `unavailable`", () => {
    expect(ADMIT_REFUSAL_PRESENTATION.unknown_studio).toBe("unknown_studio");
    expect(ADMIT_REFUSAL_PRESENTATION.not_admissible).toBe("not_admissible");

    expect(admitResultToOutcome("unknown_studio", null, "accepted")).toEqual({
      state: "refused",
      code: "unknown_studio",
    });
    expect(admitResultToOutcome("not_admissible", null, "accepted")).toEqual({
      state: "refused",
      code: "not_admissible",
    });

    for (const refusal of ADMIT_SERVER_REFUSALS) {
      expect(
        ADMIT_REFUSAL_PRESENTATION[refusal],
        `${refusal} is a definite refusal and must not read as unavailable`,
      ).not.toBe("unavailable");
    }
  });

  it("keeps the refusals the composer CAN fix distinguishable", () => {
    for (const scoped of ["invalid_service", "invalid_scope_dates", "invalid_weekdays"] as const) {
      expect(ADMIT_REFUSAL_PRESENTATION[scoped]).toBe("scope_not_supported");
    }
    expect(ADMIT_REFUSAL_PRESENTATION.not_found).toBe("not_found");
    expect(ADMIT_REFUSAL_PRESENTATION.already_invited).toBe("already_invited");
  });

  it("fails closed on anything it does not recognise", () => {
    expect(admitResultToOutcome("newly_invented_refusal", null, "accepted")).toEqual({
      state: "indeterminate",
      code: "unavailable",
    });
    for (const junk of [null, undefined, 42, {}, [], true, ""]) {
      const outcome = admitResultToOutcome(junk, "2026-09-12T10:00:00.000Z", "accepted");
      expect(outcome.state, `${String(junk)} must not read as committed`).not.toBe("committed");
      expect(outcome).toEqual({ state: "indeterminate", code: "unavailable" });
    }
    for (const inherited of ["constructor", "toString", "__proto__"]) {
      expect(admitResultToOutcome(inherited, null, "accepted")).toEqual({
        state: "indeterminate",
        code: "unavailable",
      });
    }
  });

  it("never synthesises an expiry for a success it cannot date", () => {
    expect(admitResultToOutcome("admitted", "2026-09-12T10:00:00.000Z", "accepted")).toEqual({
      state: "committed",
      expiresAt: "2026-09-12T10:00:00.000Z",
      delivery: "accepted",
    });
    for (const missing of [null, undefined, "", "   ", 0]) {
      expect(admitResultToOutcome("admitted", missing, "accepted")).toEqual({
        state: "indeterminate",
        code: "unavailable",
      });
    }
  });

  const VALID_WIRE_INSTANTS = [
    "2026-09-12T15:00:00.000Z",
    "2026-09-12T15:00:00Z",
    "2026-09-12T15:00:00.074892+00:00",
    "2026-09-12T15:00:00.5Z",
    "2026-09-12T15:00:00+01:00",
    "2026-09-12T15:00:00-05:00",
    "2026-09-12T15:00:00+0000",
    "2026-09-12T15:00:00.074892Z",
    "2026-09-12T23:59:59Z", // the real last second of the day
    "2026-09-12T00:00:00Z", // and its first
    "2028-02-29T00:00:00Z", // a real leap day
  ] as const;

  const MALFORMED_EXPIRIES = [
    "",
    "   ",
    "not-a-date",
    "2026-09-12", // date only: no instant
    "2026-09-12T15:00:00", // no zone: an instant in nobody's particular time
    "2026-09-12T15:00", // no seconds
    "2026-02-30T00:00:00Z", // impossible day — Date.parse ACCEPTS this
    "2027-02-29T00:00:00Z", // not a leap year
    "2026-13-01T00:00:00Z", // impossible month
    "2026-09-12T24:00:00Z", // hour 24: Date.parse ACCEPTS and rolls to the 13th
    "2026-09-12T24:00:00+00:00", // the same, offset-spelled
    "2026-09-12T24:30:00Z",
    "2026-09-12T25:00:00Z", // impossible hour
    "2026-09-12T15:60:00Z", // impossible minute
    "2026-09-12 15:00:00+00:00", // space separator: not what this wire emits
    "2026-09-12T15:00:00+00", // two-digit offset: V8 cannot parse it
    "  2026-09-12T15:00:00Z  ", // padded
    null,
    undefined,
    0,
    1757678400000, // a real epoch value, but not a string
    {},
    [],
    true,
    new Date("2026-09-12T15:00:00Z"), // a Date object, not wire text
  ];

  it("accepts every instant spelling this wire carries", () => {
    for (const valid of VALID_WIRE_INSTANTS) {
      expect(isWireInstant(valid), `${valid} must be accepted`).toBe(true);
      expect(admitResultToOutcome("admitted", valid, "accepted")).toEqual({
        state: "committed",
        expiresAt: valid,
        delivery: "accepted",
      });
    }
  });

  it("refuses every malformed expiry, and NONE of them can become success", () => {
    for (const junk of MALFORMED_EXPIRIES) {
      expect(isWireInstant(junk), `${String(junk)} must be refused`).toBe(false);
      const outcome = admitResultToOutcome("admitted", junk, "accepted");
      expect(
        outcome.state,
        `admitted + ${String(junk)} must not read as committed`,
      ).not.toBe("committed");
      expect(outcome).toEqual({ state: "indeterminate", code: "unavailable" });
    }
  });

  it("each validation layer catches something the others do not", () => {
    expect(Number.isNaN(Date.parse("2026-09-12"))).toBe(false);
    expect(Number.isNaN(Date.parse("2026-09-12T15:00:00"))).toBe(false);
    expect(WIRE_INSTANT_SHAPE.test("2026-02-30T00:00:00Z")).toBe(true);
    expect(Number.isNaN(Date.parse("2026-02-30T00:00:00Z"))).toBe(false);
    expect(new Date("2026-02-30T00:00:00Z").getUTCDate()).toBe(2);
    expect(WIRE_INSTANT_SHAPE.test("2026-09-12T25:00:00Z")).toBe(true);
    expect(Number.isNaN(Date.parse("2026-09-12T25:00:00Z"))).toBe(true);
  });
});

describe("hour 24 is not a time of day this wire accepts", () => {
  it("refuses hour 24 and keeps hour 23 valid", () => {
    expect(isWireInstant("2026-09-12T23:59:59Z")).toBe(true);
    expect(isWireInstant("2026-09-12T24:00:00Z")).toBe(false);
    expect(isWireInstant("2026-09-12T24:00:00+00:00")).toBe(false);

    expect(Number.isNaN(Date.parse("2026-09-12T24:00:00Z"))).toBe(false);
    expect(new Date("2026-09-12T24:00:00Z").toISOString()).toBe(
      "2026-09-13T00:00:00.000Z",
    );

    expect(isWireInstant("2026-09-12T23:60:00Z")).toBe(false);
    expect(isWireInstant("2026-09-12T23:59:60Z")).toBe(false);
    expect(Number.isNaN(Date.parse("2026-09-12T23:59:60Z"))).toBe(true);

    for (const bad of ["2026-09-12T24:00:00Z", "2026-09-12T24:00:00+00:00"]) {
      expect(admitResultToOutcome("admitted", bad, "accepted")).toEqual({
        state: "indeterminate",
        code: "unavailable",
      });
    }
  });
});

describe("admission and delivery are two facts, never one", () => {
  const ISO = "2026-09-12T10:00:00.000Z";

  it("reports the invitation as existing whatever the email did", () => {
    for (const delivery of INVITATION_DELIVERY_STATES) {
      const outcome = admitResultToOutcome("admitted", ISO, delivery);
      expect(outcome.state, `${delivery} must not read as admission failure`).toBe(
        "committed",
      );
      expect(outcome).toEqual({ state: "committed", expiresAt: ISO, delivery });
    }
  });

  it("keeps the three states distinct", () => {
    expect(new Set(INVITATION_DELIVERY_STATES).size).toBe(3);
    const states = INVITATION_DELIVERY_STATES.map(
      (d) => admitResultToOutcome("admitted", ISO, d) as { delivery: string },
    ).map((o) => o.delivery);
    expect(states).toEqual(["accepted", "unknown", "refused"]);
    expect(new Set(states).size).toBe(3);
  });

  it("fails closed to `unknown`, never to a claim", () => {
    for (const junk of [undefined, null, "", "sent", "delivered", "ACCEPTED", 0, {}, [], true]) {
      expect(deliveryStateFrom(junk), `${String(junk)} must fail closed`).toBe("unknown");
      const outcome = admitResultToOutcome("admitted", ISO, junk);
      expect(outcome).toEqual({ state: "committed", expiresAt: ISO, delivery: "unknown" });
    }
  });

  it("cannot express a success without a delivery state", () => {
    const withDelivery: InvitationOutcome = {
      state: "committed",
      expiresAt: ISO,
      delivery: "unknown",
    };
    expect(withDelivery.state).toBe("committed");
    // @ts-expect-error a committed outcome with no delivery state is not an InvitationOutcome
    const withoutDelivery: InvitationOutcome = { state: "committed", expiresAt: ISO };
    expect(withoutDelivery).toBeDefined();

    for (const delivery of [undefined, "accepted", "refused", "nonsense"]) {
      const outcome = admitResultToOutcome("admitted", ISO, delivery);
      expect(outcome.state).toBe("committed");
      if (outcome.state === "committed") {
        expect(INVITATION_DELIVERY_STATES as ReadonlyArray<string>).toContain(
          outcome.delivery,
        );
      }
    }
  });

  it("only `accepted` may imply the email went out", () => {
    expect(Object.keys(INVITATION_DELIVERY_COPY).sort()).toEqual(
      [...INVITATION_DELIVERY_STATES].sort(),
    );
    for (const state of ["unknown", "refused"] as const) {
      expect(INVITATION_DELIVERY_COPY[state]).not.toMatch(/\bsent\b/i);
      expect(INVITATION_DELIVERY_COPY[state]).toMatch(/created/i);
    }
    expect(INVITATION_DELIVERY_COPY.unknown).toMatch(/could not be confirmed/i);
    expect(INVITATION_DELIVERY_COPY.refused).toMatch(/not accepted/i);

    for (const state of INVITATION_DELIVERY_STATES) {
      expect(INVITATION_DELIVERY_COPY[state]).not.toMatch(/resend|try again|retry/i);
    }
  });

  it("leaves the admission refusal vocabulary untouched", () => {
    for (const state of INVITATION_DELIVERY_STATES) {
      expect(INVITE_TO_BOOK_FAILURES as ReadonlyArray<string>).not.toContain(state);
    }
    for (const delivery of ["accepted", "refused", undefined]) {
      expect(admitResultToOutcome("not_admissible", ISO, delivery)).toEqual({
        state: "refused",
        code: "not_admissible",
      });
    }
    expect(admitResultToOutcome("admitted", "not-a-date", "accepted")).toEqual({
      state: "indeterminate",
      code: "unavailable",
    });
  });
});

describe("a lost answer is neither a success nor a refusal", () => {
  const ISO = "2026-09-12T10:00:00.000Z";

  it("gives transport loss its own state", () => {
    expect(INDETERMINATE_ADMISSION).toEqual({
      state: "indeterminate",
      code: "unavailable",
    });
    expect(INDETERMINATE_ADMISSION.state).not.toBe("refused");
    expect(INDETERMINATE_ADMISSION.state).not.toBe("committed");
    expect(Object.isFrozen(INDETERMINATE_ADMISSION)).toBe(true);
  });

  it("cannot put the indeterminate code in the definite-refusal arm", () => {
    // @ts-expect-error `unavailable` is not a definite refusal
    const notDefinite: DefiniteInviteToBookRefusal = "unavailable";
    expect(notDefinite).toBeDefined();

    // @ts-expect-error a refused outcome may not carry the indeterminate code
    const badRefusal: InvitationOutcome = { state: "refused", code: "unavailable" };
    expect(badRefusal).toBeDefined();

    // @ts-expect-error a definite code cannot inhabit the indeterminate arm
    const badIndeterminate: InvitationOutcome = { state: "indeterminate", code: "not_found" };
    expect(badIndeterminate).toBeDefined();
  });

  it("routes every unreadable server answer to indeterminate, never to refused", () => {
    for (const junk of ["newly_invented_refusal", "", "ok", null, undefined, 42, {}, [], true]) {
      const outcome = admitResultToOutcome(junk, ISO, "accepted");
      expect(outcome, `${String(junk)} must be indeterminate`).toEqual(
        INDETERMINATE_ADMISSION,
      );
      expect(outcome.state).not.toBe("committed");
      expect(outcome.state).not.toBe("refused");
    }
  });

  it("keeps every authoritative refusal DEFINITE", () => {
    for (const refusal of ADMIT_SERVER_REFUSALS) {
      const outcome = admitResultToOutcome(refusal, ISO, "accepted");
      expect(outcome.state, `${refusal} is an authoritative answer`).toBe("refused");
      if (outcome.state === "refused") {
        expect(outcome.code).not.toBe("unavailable");
        expect(INVITE_TO_BOOK_FAILURES as ReadonlyArray<string>).toContain(outcome.code);
      }
    }
  });

  it("commits regardless of what the email did", () => {
    for (const delivery of INVITATION_DELIVERY_STATES) {
      expect(admitResultToOutcome("admitted", ISO, delivery)).toEqual({
        state: "committed",
        expiresAt: ISO,
        delivery,
      });
    }
    const shapes = INVITATION_DELIVERY_STATES.map((d) =>
      JSON.stringify(admitResultToOutcome("admitted", ISO, d)),
    );
    expect(new Set(shapes).size).toBe(3);
  });

  it("an undatable success is indeterminate, not refused", () => {
    expect(admitResultToOutcome("admitted", "not-a-date", "accepted")).toEqual(
      INDETERMINATE_ADMISSION,
    );
    expect(admitResultToOutcome("admitted", "2026-09-12T24:00:00Z", "accepted")).toEqual(
      INDETERMINATE_ADMISSION,
    );
  });

  it("never tells the practitioner it failed, or to just try again", () => {
    expect(INDETERMINATE_ADMISSION_COPY).not.toMatch(/\bfailed\b/i);
    expect(INDETERMINATE_ADMISSION_COPY).not.toMatch(/send again|resend/i);
    expect(INDETERMINATE_ADMISSION_COPY).toMatch(/could ?n[o']?t confirm/i);
    expect(INDETERMINATE_ADMISSION_COPY).toMatch(/check the waitlist/i);
    const again = INDETERMINATE_ADMISSION_COPY.search(/again/i);
    const check = INDETERMINATE_ADMISSION_COPY.search(/check the waitlist/i);
    expect(again === -1 || check < again).toBe(true);
  });
});

describe("the validated scope requires a service the draft may still lack", () => {

  it("accepts a concrete service", () => {
    const scope: BookingScope = {
      serviceId: "svc-1",
      windowDays: 7,
      allowedWeekdays: null,
    };
    const input: InviteToBookInput = { entryId: "e1", scope };
    expect(input.scope.serviceId).toBe("svc-1");
  });

  it("REJECTS a null service at the type level", () => {
    // @ts-expect-error a validated scope may not carry an unchosen service
    const scope: BookingScope = { serviceId: null, windowDays: 7, allowedWeekdays: null };
    expect(scope).toBeDefined();

    const input: InviteToBookInput = {
      entryId: "e1",
      scope: {
        // @ts-expect-error ...and the same through the adapter input
        serviceId: null,
        windowDays: 7,
        allowedWeekdays: null,
      },
    };
    expect(input).toBeDefined();
  });

  it("still allows an INCOMPLETE draft to exist", () => {
    const incomplete: InviteDraft = { ...emptyDraft(), serviceId: null };
    expect(incomplete.serviceId).toBeNull();
    expect(draftToInviteInput("e1", incomplete)).toBeNull();
    expect(validateDraft(incomplete).ok).toBe(false);
  });

  it("produces exactly the chosen service, with no default or empty string", () => {
    const chosen = draftToInviteInput(
      "e1",
      { ...emptyDraft(), serviceId: "svc-2" },
      { serviceIds: ["svc-1", "svc-2"] },
    );
    expect(chosen?.scope.serviceId).toBe("svc-2");
    expect(chosen?.scope.serviceId).not.toBe("");

    expect(
      draftToInviteInput("e1", { ...emptyDraft(), serviceId: "svc-gone" }, {
        serviceIds: ["svc-1"],
      }),
    ).toBeNull();
  });
});

describe("a blank identifier is not a chosen service", () => {

  const BLANK_IDENTIFIERS = [
    null,
    "",
    " ",
    "   ",
    "\t",
    "\n",
    "\r\n",
    "\t \n ",
    "\u00a0", // non-breaking space alone
    "\u00a0\u00a0",
    " \u00a0\t ", // mixed
    "\u3000", // ideographic space
  ];

  it("refuses every blank or whitespace-only identifier", () => {
    for (const blank of BLANK_IDENTIFIERS) {
      const draft = { ...emptyDraft(), serviceId: blank as string | null };
      const result = validateDraft(draft);
      expect(result.ok, `${JSON.stringify(blank)} was accepted`).toBe(false);
      expect(result.ok === false && result.errors.service).toBeTruthy();
      expect(draftToInviteInput("e1", draft), `${JSON.stringify(blank)}`).toBeNull();
    }
  });

  it("fails closed on a malformed non-string, without throwing", () => {
    for (const malformed of [42, 0, true, false, {}, [], undefined, Symbol("s"), () => "svc-1"]) {
      const draft = { ...emptyDraft(), serviceId: malformed as unknown as string };
      expect(() => validateDraft(draft)).not.toThrow();
      expect(validateDraft(draft).ok, `${String(malformed)} was accepted`).toBe(false);
      expect(draftToInviteInput("e1", draft)).toBeNull();
    }
  });

  it("passes a real identifier through UNCHANGED", () => {
    for (const id of ["svc-1", "a", "svc with spaces inside", " svc-1 ", "\u200bsvc"]) {
      const input = draftToInviteInput("e1", { ...emptyDraft(), serviceId: id });
      expect(input?.scope.serviceId, `${JSON.stringify(id)} was altered`).toBe(id);
    }
  });

  it("still checks membership when a service list IS supplied", () => {
    const stale = { ...emptyDraft(), serviceId: "svc-gone" };
    expect(validateDraft(stale, { serviceIds: ["svc-1", "svc-2"] }).ok).toBe(false);
    expect(draftToInviteInput("e1", stale, { serviceIds: ["svc-1"] })).toBeNull();
    expect(validateDraft(stale, { serviceIds: ["svc-gone"] }).ok).toBe(true);
  });

  it("refuses everything when the supplied service list is empty", () => {
    for (const id of ["svc-1", "anything", null]) {
      expect(
        validateDraft({ ...emptyDraft(), serviceId: id }, { serviceIds: [] }).ok,
      ).toBe(false);
    }
  });

  it("a valid draft still validates, so none of the above is over-broad", () => {
    const valid = { ...emptyDraft(), serviceId: "svc-1" };
    expect(validateDraft(valid).ok).toBe(true);
    expect(validateDraft(valid, { serviceIds: ["svc-1"] }).ok).toBe(true);
    expect(draftToInviteInput("e1", valid)?.scope.serviceId).toBe("svc-1");
  });
});

describe("0325 — admit refuses while a response is waiting for the owner", () => {
  it("maps pending_owner_review to a definite refusal, not 'try again' and not indeterminate", () => {
    const outcome = admitResultToOutcome("pending_owner_review", null, undefined);
    expect(outcome).toEqual({ state: "refused", code: "pending_owner_review" });
  });
  it("shows neutral owner copy: nothing was created, no name, no answer, no code", () => {
    const notice = invitationNoticeFor(admitResultToOutcome("pending_owner_review", null, undefined));
    expect(notice.tone).toBe("error");
    expect(notice.invitationExists).toBe(false);
    expect(notice.message).toBe("This person has a response waiting for your review. Follow up below before inviting them again.");
    expect(notice.message).toBe(PENDING_OWNER_REVIEW_COPY);
    expect(notice.message).not.toMatch(/pending_owner_review|try again|answer/i);
  });
});

describe("the live admit refusals reach the owner with the right meaning (0324 + 0325)", () => {
  it("maps no_capacity, invalid_fit and pending_owner_review to definite refusals with their own outcomes", () => {
    expect(admitResultToOutcome("no_capacity", null, undefined)).toEqual({ state: "refused", code: "no_capacity" });
    expect(admitResultToOutcome("invalid_fit", null, undefined)).toEqual({ state: "refused", code: "invalid_input" });
    expect(admitResultToOutcome("pending_owner_review", null, undefined)).toEqual({ state: "refused", code: "pending_owner_review" });
  });
  it("each shows its own copy, none of them the raw code, and the three differ", () => {
    const msg = (r: string) => invitationNoticeFor(admitResultToOutcome(r, null, undefined)).message;
    const set = new Set([msg("no_capacity"), msg("invalid_fit"), msg("pending_owner_review")]);
    expect(set.size).toBe(3);
    for (const r of ["no_capacity", "invalid_fit", "pending_owner_review"]) expect(msg(r)).not.toContain(r);
    expect(msg("pending_owner_review")).toBe(PENDING_OWNER_REVIEW_COPY);
  });
});
