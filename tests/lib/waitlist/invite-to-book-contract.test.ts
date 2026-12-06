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
  type InvitationOutcome,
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
const ISO = "2026-09-12T10:00:00.000Z";
describe("every failure the adapter may report is one a command can produce", () => {
  it("covers each shipped refusal, never a success, and invents only these codes", () => {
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
    for (const code of INVITE_TO_BOOK_FAILURES as ReadonlyArray<string>) {
      expect(SUCCESS_CODES.has(code), `"${code}" is a success code`).toBe(false);
    }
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
});
describe("which adapter methods MUST be atomic, derived from the edge list", () => {
  it.each([
    ["waiting", "invited", 2],
    ["claimed", "invited", 1],
    ["invited", "waiting", 2],
    ["expired", "waiting", 1],
    ["released", "waiting", 1],
    ["invited", "invited", 4],
    ["invited", "released", 1],
  ])("%s -> %s takes %i hop(s)", (from, to, n) => {
    expect(hops(from, to)).toBe(n);
  });
  it("reads twelve edges, none invited -> waiting, with converted and removed terminal", () => {
    const edges = legalEdges();
    expect(edges).toHaveLength(12);
    for (const [from, to] of edges) {
      expect(WAITLIST_ENTRY_STATUSES).toContain(from);
      expect(WAITLIST_ENTRY_STATUSES).toContain(to);
    }
    expect(functionBody("issue_new_client_waitlist_invitation")).toContain("not_claimed");
    expect(functionBody("expire_new_client_waitlist_invitation")).toContain("not_expired");
    expect(edges).not.toContainEqual(["invited", "waiting"]);
    for (const terminal of ["converted", "removed"] as const) {
      const out = edges.filter(([from]) => from === terminal);
      expect(out, `${terminal} must be terminal`).toEqual([]);
    }
  });
});
describe("the issuing command's schema, and no adapter bound to it yet", () => {
  it("mints the token, stores only its digest, and refuses an out-of-range ttl", () => {
    const table = ALL_SQL.slice(
      ALL_SQL.indexOf("create table if not exists public.new_client_waitlist_invitations"),
    );
    const columns = table.slice(0, table.indexOf("\n);"));
    expect(columns).toContain("token_hash");
    expect(/^\s*(raw_token|token)\s+text/m.test(columns)).toBe(false);
    expect(RESEND_MINTS_A_NEW_LINK).toMatch(/new booking link/i);
    expect(RESEND_MINTS_A_NEW_LINK).toMatch(/stops working/i);
    const issue = functionBody("issue_new_client_waitlist_invitation");
    expect(issue).toContain("gen_random_bytes");
    expect(issue).toContain("digest");
    expect(issue).toMatch(/values[\s\S]*v_hash/);
    expect(issue).toContain("invalid_ttl");
    expect(issue).toMatch(/v_ttl\s*<\s*1\s*or\s*v_ttl\s*>\s*168/);
  });
  it("binds no adapter, names the unwired control, and types the failure list", () => {
    expect(NO_ADAPTER_BOUND).toBeNull();
    const reason = adapterMissingReason("Return to waitlist");
    expect(reason).toContain("Return to waitlist");
    expect(reason.toLowerCase()).not.toContain("sending is not available");
    const exhaustive: Record<InviteToBookFailure, true> = Object.fromEntries(
      INVITE_TO_BOOK_FAILURES.map((c) => [c, true]),
    ) as Record<InviteToBookFailure, true>;
    expect(Object.keys(exhaustive).sort()).toEqual([...INVITE_TO_BOOK_FAILURES].sort());
  });
});
describe("the admission vocabulary this component was REVIEWED against", () => {
  const expectedRefusals = [
    "already_declined_offer",
    "already_invited",
    "invalid_fit",
    "invalid_input",
    "invalid_scope_dates",
    "invalid_service",
    "invalid_ttl",
    "invalid_weekdays",
    "no_capacity",
    "no_round_open",
    "not_admissible",
    "not_claimed",
    "not_found",
    "not_waiting",
    "pending_owner_review",
    "round_full",
    "unknown_studio",
  ];
  it("types every refusal known at the reviewed #685 head, with its provenance", () => {
    expect(ADMIT_SERVER_SUCCESS).toBe("admitted");
    expect(
      [...ADMIT_SERVER_REFUSALS].sort(),
      "a refusal known at the reviewed #685 head is not represented",
    ).toEqual(expectedRefusals);
    expect(ADMIT_VOCABULARY_REVIEWED_AT).toBe(
      "519cfe6cf7e3281d4c445a35f34653c10b054100",
    );
    expect(INTEGRATION_EXHAUSTIVENESS_OBLIGATION).toMatch(/assembly time/i);
    expect(INTEGRATION_EXHAUSTIVENESS_OBLIGATION).toMatch(/unmapped current result is RED/i);
    expect(INTEGRATION_INPUT_REVALIDATION_OBLIGATION).toMatch(/re-validate/i);
    expect(INTEGRATION_INPUT_REVALIDATION_OBLIGATION).toMatch(/server-side/i);
    expect(INTEGRATION_INPUT_REVALIDATION_OBLIGATION).toMatch(
      /existence, tenancy and eligibility/i,
    );
  });
  it("gives every server result a definite presentation inside the contract", () => {
    expect(Object.keys(ADMIT_REFUSAL_PRESENTATION).sort()).toEqual(expectedRefusals);
    for (const refusal of ADMIT_SERVER_REFUSALS) {
      const shown = ADMIT_REFUSAL_PRESENTATION[refusal];
      expect(
        INVITE_TO_BOOK_FAILURES as ReadonlyArray<string>,
        `${refusal} maps to a code outside the contract`,
      ).toContain(shown);
      expect(shown, `${refusal} must not read as unavailable`).not.toBe("unavailable");
      expect(admitResultToOutcome(refusal, ISO, "accepted")).toEqual({
        state: "refused",
        code: shown,
      });
    }
  });
  it.each([
    ["unknown_studio", "unknown_studio"],
    ["not_admissible", "not_admissible"],
    ["invalid_service", "scope_not_supported"],
    ["invalid_scope_dates", "scope_not_supported"],
    ["invalid_weekdays", "scope_not_supported"],
    ["not_found", "not_found"],
    ["already_invited", "already_invited"],
    ["no_capacity", "no_capacity"],
    ["invalid_fit", "invalid_input"],
    ["pending_owner_review", "pending_owner_review"],
  ])("maps %s to the definite refusal %s", (result, code) => {
    expect(admitResultToOutcome(result, null, undefined)).toEqual({
      state: "refused",
      code,
    });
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
    "2026-09-12T23:60:00Z",
    "2026-09-12T23:59:60Z",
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
  it("accepts every instant spelling this wire carries, and nothing malformed", () => {
    for (const valid of VALID_WIRE_INSTANTS) {
      expect(isWireInstant(valid), `${valid} must be accepted`).toBe(true);
      expect(admitResultToOutcome("admitted", valid, "accepted")).toEqual({
        state: "committed",
        expiresAt: valid,
        delivery: "accepted",
      });
    }
    for (const junk of MALFORMED_EXPIRIES) {
      expect(isWireInstant(junk), `${String(junk)} must be refused`).toBe(false);
      expect(
        admitResultToOutcome("admitted", junk, "accepted"),
        `admitted + ${String(junk)} must be indeterminate`,
      ).toEqual(INDETERMINATE_ADMISSION);
    }
  });
});
describe("admission and delivery are two facts; a lost answer is a third", () => {
  it("commits with each delivery state, failing closed to `unknown`, never a claim", () => {
    const outcomes = INVITATION_DELIVERY_STATES.map((delivery) =>
      admitResultToOutcome("admitted", ISO, delivery),
    );
    expect(outcomes).toEqual(
      ["accepted", "unknown", "refused"].map((delivery) => ({
        state: "committed",
        expiresAt: ISO,
        delivery,
      })),
    );
    const unreadable = ["", "sent", "delivered", "ACCEPTED", "nonsense"];
    for (const junk of [...unreadable, undefined, null, 0, {}, [], true]) {
      expect(deliveryStateFrom(junk), `${String(junk)} must fail closed`).toBe("unknown");
      const outcome = admitResultToOutcome("admitted", ISO, junk);
      expect(outcome).toEqual({ state: "committed", expiresAt: ISO, delivery: "unknown" });
    }
  });
  it("types success with a delivery state, and keeps indeterminate apart from refusal", () => {
    const withDelivery: InvitationOutcome = {
      state: "committed",
      expiresAt: ISO,
      delivery: "unknown",
    };
    expect(withDelivery.state).toBe("committed");
    // @ts-expect-error a committed outcome with no delivery state is not an InvitationOutcome
    const withoutDelivery: InvitationOutcome = { state: "committed", expiresAt: ISO };
    expect(withoutDelivery).toBeDefined();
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
  it("only `accepted` may imply the email went out; refusals are untouched", () => {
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
    for (const state of INVITATION_DELIVERY_STATES) {
      expect(INVITE_TO_BOOK_FAILURES as ReadonlyArray<string>).not.toContain(state);
    }
    for (const delivery of ["accepted", "refused", undefined]) {
      expect(admitResultToOutcome("not_admissible", ISO, delivery)).toEqual({
        state: "refused",
        code: "not_admissible",
      });
    }
  });
  it("routes every unreadable or inherited server answer to a frozen indeterminate", () => {
    expect(INDETERMINATE_ADMISSION).toEqual({
      state: "indeterminate",
      code: "unavailable",
    });
    expect(Object.isFrozen(INDETERMINATE_ADMISSION)).toBe(true);
    const unknown = ["newly_invented_refusal", "", "ok", "constructor", "toString", "__proto__"];
    for (const junk of [...unknown, null, undefined, 42, {}, [], true]) {
      expect(
        admitResultToOutcome(junk, ISO, "accepted"),
        `${String(junk)} must be indeterminate`,
      ).toEqual(INDETERMINATE_ADMISSION);
    }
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
describe("the validated scope requires a real chosen service", () => {
  it("types a draft's service as optional but a validated scope's as required", () => {
    const valid: InviteToBookInput = {
      entryId: "e1",
      scope: { serviceId: "svc-1", windowDays: 7, allowedWeekdays: null },
    };
    expect(valid.scope.serviceId).toBe("svc-1");
    const incomplete: InviteDraft = { ...emptyDraft(), serviceId: null };
    expect(incomplete.serviceId).toBeNull();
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
  const MALFORMED = [42, 0, true, false, {}, [], undefined, Symbol("s"), () => "svc-1"];
  it("refuses every blank, whitespace-only or non-string identifier, without throwing", () => {
    for (const blank of [...BLANK_IDENTIFIERS, ...MALFORMED]) {
      const draft = { ...emptyDraft(), serviceId: blank as unknown as string | null };
      expect(() => validateDraft(draft)).not.toThrow();
      const result = validateDraft(draft);
      expect(result.ok, `${String(blank)} was accepted`).toBe(false);
      expect(result.ok === false && result.errors.service).toBeTruthy();
      expect(draftToInviteInput("e1", draft), String(blank)).toBeNull();
    }
  });
  it("passes a real identifier through UNCHANGED", () => {
    for (const id of ["svc-1", "a", "svc with spaces inside", " svc-1 ", "\u200bsvc"]) {
      const input = draftToInviteInput("e1", { ...emptyDraft(), serviceId: id });
      expect(input?.scope.serviceId, `${JSON.stringify(id)} was altered`).toBe(id);
    }
  });
  it("checks membership in a supplied service list; an empty list refuses all", () => {
    const stale = { ...emptyDraft(), serviceId: "svc-gone" };
    expect(validateDraft(stale, { serviceIds: ["svc-1", "svc-2"] }).ok).toBe(false);
    expect(draftToInviteInput("e1", stale, { serviceIds: ["svc-1"] })).toBeNull();
    expect(validateDraft(stale, { serviceIds: ["svc-gone"] }).ok).toBe(true);
    const chosen = { ...emptyDraft(), serviceId: "svc-2" };
    expect(
      draftToInviteInput("e1", chosen, { serviceIds: ["svc-1", "svc-2"] })?.scope.serviceId,
    ).toBe("svc-2");
    for (const id of ["svc-1", "anything", null]) {
      expect(
        validateDraft({ ...emptyDraft(), serviceId: id }, { serviceIds: [] }).ok,
      ).toBe(false);
    }
  });
});
describe("the live admit refusals reach the owner with the right meaning (0324 + 0325)", () => {
  it("each shows its own neutral copy, never the raw code; nothing was created", () => {
    const notice = invitationNoticeFor(admitResultToOutcome("pending_owner_review", null, undefined));
    expect(notice.tone).toBe("error");
    expect(notice.invitationExists).toBe(false);
    expect(notice.message).toBe("This person has a response waiting for your review. Follow up below before inviting them again.");
    expect(notice.message).toBe(PENDING_OWNER_REVIEW_COPY);
    expect(notice.message).not.toMatch(/pending_owner_review|try again|answer/i);
    const msg = (r: string) => invitationNoticeFor(admitResultToOutcome(r, null, undefined)).message;
    const set = new Set([msg("no_capacity"), msg("invalid_fit"), msg("pending_owner_review")]);
    expect(set.size).toBe(3);
    for (const r of ["no_capacity", "invalid_fit", "pending_owner_review"]) expect(msg(r)).not.toContain(r);
  });
});
