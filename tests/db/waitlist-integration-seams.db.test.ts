import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { adminQuery, closePool, seedStudio, type SeededStudio } from "./helpers/harness";
import { E2E_SUPABASE_URL, E2E_SERVICE_ROLE_KEY } from "@/e2e/helpers/local-env";
type SentMail = { payload: { subject: string; text: string } };
const hoisted = vi.hoisted(() => ({
  sends: [] as SentMail[],
  jar: new Map<string, string>(),
  proofGateAllowed: { value: true },
  proofGateCalls: [] as Array<{ studioId: string; invitationId: string }>,
  requestHeaders: new Headers({ "x-forwarded-for": "203.0.113.21" }),
}));
vi.mock("@/lib/email/client", () => ({
  FROM_ADDRESS: "Hone <hello@hone.care>",
  getResendTransport: () => null,
  resend: {
    emails: {
      send: async (payload: SentMail["payload"]) => {
        hoisted.sends.push({ payload });
        return { data: { id: `msg_${hoisted.sends.length}` }, error: null };
      },
    },
  },
}));
vi.mock("@/lib/rate-limit/public", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rate-limit/public")>();
  return {
    ...actual,
    limitWaitlistProofRequest: async (args: {
      headers: Headers;
      studioId: string;
      invitationId: string;
    }) => {
      hoisted.proofGateCalls.push({
        studioId: args.studioId,
        invitationId: args.invitationId,
      });
      return hoisted.proofGateAllowed.value
        ? { allowed: true as const }
        : { allowed: false as const, retryAfterSeconds: 60 };
    },
  };
});
vi.mock("@/lib/supabase/queries", async (orig) => ({
  ...((await orig()) as object),
  getCurrentPractitionerWithStudio: async () => ({
    practitioner: { role: "owner", user_id: null },
    studio: { id: "studio-under-test", slug: "studio-a" },
  }),
}));
vi.mock("@/lib/booking/new-client-admission", async (orig) => ({
  ...((await orig()) as object),
  getNewClientAdmissionMode: async () => ({ ok: true, mode: "waitlist", source: "persisted" }),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    getAll: () => Array.from(hoisted.jar, ([name, value]) => ({ name, value })),
    get: (name: string) =>
      hoisted.jar.has(name) ? { name, value: hoisted.jar.get(name) } : undefined,
    set: (name: string, value: string) => {
      if (value === "") hoisted.jar.delete(name);
      else hoisted.jar.set(name, value);
    },
  }),
  headers: async () => hoisted.requestHeaders,
}));
if (typeof (globalThis as { WebSocket?: unknown }).WebSocket === "undefined") {
  (globalThis as { WebSocket?: unknown }).WebSocket = class WebSocketStub {};
}
const savedEnv = {
  url: process.env.NEXT_PUBLIC_SUPABASE_URL,
  key: process.env.SUPABASE_SERVICE_ROLE_KEY,
  secret: process.env.APPOINTMENT_SIGNING_SECRET,
};
beforeAll(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = E2E_SUPABASE_URL;
  process.env.SUPABASE_SERVICE_ROLE_KEY = E2E_SERVICE_ROLE_KEY;
  process.env.APPOINTMENT_SIGNING_SECRET = "wait-integration-seams-secret";
});
afterAll(async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = savedEnv.url;
  process.env.SUPABASE_SERVICE_ROLE_KEY = savedEnv.key;
  process.env.APPOINTMENT_SIGNING_SECRET = savedEnv.secret;
  await closePool();
});
beforeEach(() => {
  hoisted.sends.length = 0;
  hoisted.proofGateCalls.length = 0;
  hoisted.jar.clear();
  hoisted.proofGateAllowed.value = true;
});
type Offer = {
  studio: SeededStudio;
  serviceId: string;
  entryId: string;
  invitationId: string;
  token: string;
  email: string;
};
async function seedOffer(label: string): Promise<Offer> {
  const studio = await seedStudio(label);
  await adminQuery(
    `update public.studios set slug = $2, timezone = 'UTC' where id = $1`,
    [studio.studioId, `wl-s-${studio.studioId.slice(0, 8)}`],
  );
  const svc = await adminQuery(
    `insert into public.services
       (studio_id, name, default_duration_minutes, price_cents, active, modality)
     values ($1, $2, 60, 10000, true, 'consultation') returning id`,
    [studio.studioId, `Consultation ${label}`],
  );
  await adminQuery(
    `insert into public.studio_availability_default
       (studio_id, day_of_week, is_open, open_time, close_time, practitioner_id)
     select $1, g, true, '09:00', '17:00', null from generate_series(0, 6) g
     on conflict (studio_id, day_of_week, practitioner_id) do update
        set is_open = true, open_time = '09:00', close_time = '17:00'`,
    [studio.studioId],
  );
  const round = await adminQuery(
    `select * from public.open_new_client_waitlist_admission_round($1,$2,$3)`,
    [studio.studioId, studio.userId, 10],
  );
  expect(round.rows[0].result, "the fixture must actually open a round").toBe("opened");
  const email = `p-${label}-${studio.studioId.slice(0, 8)}@harness.local`;
  const joined = await adminQuery(
    `select result, entry_id from public.join_new_client_waitlist($1,$2,$3,$4)`,
    [studio.studioId, `Prospect ${label}`, email, "+15550000123"],
  );
  const entryId = joined.rows[0].entry_id as string;
  await adminQuery(`select public.claim_new_client_waitlist_entry($1,$2,$3)`, [
    studio.studioId,
    entryId,
    studio.userId,
  ]);
  const issued = await adminQuery(
    `select result, raw_token, invitation_id
       from public.issue_scoped_new_client_waitlist_invitation(
              $1,$2,$3,$4, current_date, current_date + 13, null, 72)`,
    [studio.studioId, entryId, studio.userId, svc.rows[0].id],
  );
  expect(issued.rows[0].result).toBe("issued");
  return {
    studio,
    serviceId: svc.rows[0].id as string,
    entryId,
    email,
    token: issued.rows[0].raw_token as string,
    invitationId: issued.rows[0].invitation_id as string,
  };
}
const actions = () => import("@/app/invitation/[token]/actions");
function stripComments(src: string): string {
  return src
    .split("\n")
    .filter((l) => {
      const t = l.trim();
      return !t.startsWith("//") && !t.startsWith("*") && !t.startsWith("/*");
    })
    .join("\n");
}
const challengeHash = async (invitationId: string) =>
  (
    await adminQuery(
      `select proof_challenge_hash from public.new_client_waitlist_invitations where id = $1`,
      [invitationId],
    )
  ).rows[0].proof_challenge_hash;
describe("A — the proof-request limiter is actually in the flow", () => {
  it("a refusal costs NO challenge and NO mail", async () => {
    const offer = await seedOffer("limit-deny");
    const { requestInvitationProofAction } = await actions();
    hoisted.proofGateAllowed.value = false;
    const out = await requestInvitationProofAction(offer.token);
    expect(hoisted.proofGateCalls).toHaveLength(1);
    expect(hoisted.proofGateCalls[0].invitationId).toBe(offer.invitationId);
    expect(hoisted.proofGateCalls[0].studioId).toBe(offer.studio.studioId);
    expect(hoisted.proofGateCalls[0].invitationId).not.toBe(offer.token);
    expect(await challengeHash(offer.invitationId)).toBeNull();
    expect(hoisted.sends).toHaveLength(0);
    expect(out.kind).toBe("proof");
  });
  it("an allowed request DOES mint and send — so the refusal above is not vacuous", async () => {
    const offer = await seedOffer("limit-allow");
    const { requestInvitationProofAction } = await actions();
    hoisted.proofGateAllowed.value = true;
    const out = await requestInvitationProofAction(offer.token);
    expect(hoisted.proofGateCalls).toHaveLength(1);
    expect(await challengeHash(offer.invitationId)).not.toBeNull();
    expect(hoisted.sends).toHaveLength(1);
    expect(out.kind).toBe("proof");
    if (out.kind === "proof") expect(out.stage.kind).toBe("sent");
  });
  it("the limiter is wired at the call site, keyed on the invitation", () => {
    const src = readFileSync("app/invitation/[token]/actions.ts", "utf8");
    expect(src).toContain("limitWaitlistProofRequest");
    expect(src).toContain("invitationId: ctx.resolve.invitation.invitationId");
  });
});
describe("C — a declined invitation is not a live invitation", () => {
  it("the app predicate matches 0192's index, and the OLD one did not", async () => {
    const offer = await seedOffer("declined");
    const begun = await adminQuery(
      `select raw_challenge from public.begin_waitlist_invitation_proof($1, 15)`,
      [offer.token],
    );
    const done = await adminQuery(
      `select raw_capability from public.complete_waitlist_invitation_proof($1,$2)`,
      [offer.token, begun.rows[0].raw_challenge],
    );
    const declined = await adminQuery(
      `select result from public.decline_new_client_waitlist_invitation($1,$2)`,
      [offer.token, done.rows[0].raw_capability],
    );
    expect(declined.rows[0].result).toBe("declined");
    const three = await adminQuery(
      `select entry_id from public.new_client_waitlist_invitations
        where studio_id = $1 and entry_id = $2
          and redeemed_at is null and expired_at is null and released_at is null`,
      [offer.studio.studioId, offer.entryId],
    );
    expect(three.rows).toHaveLength(1);
    const four = await adminQuery(
      `select entry_id from public.new_client_waitlist_invitations
        where studio_id = $1 and entry_id = $2
          and redeemed_at is null and expired_at is null and released_at is null
          and declined_at is null`,
      [offer.studio.studioId, offer.entryId],
    );
    expect(four.rows).toHaveLength(0);
    const idx = await adminQuery(
      `select indexdef from pg_indexes
        where indexname = 'new_client_waitlist_invitations_one_live_per_entry'`,
    );
    expect(idx.rows[0].indexdef).toContain("declined_at IS NULL");
  });
  it("the practitioner page asks the four-column question", () => {
    const src = readFileSync("app/(app)/settings/waitlist/page.tsx", "utf8");
    const code = src
      .split("\n")
      .filter((l) => {
        const t = l.trim();
        return !t.startsWith("//") && !t.startsWith("*") && !t.startsWith("/*");
      })
      .join("\n");
    expect(code).toContain('.is("declined_at", null)');
  });
});
describe("service eligibility: TypeScript and SQL agree", () => {
  const CASES: Array<{ active: boolean | null; modality: string | null; name: string }> = [
    { active: true, modality: "consultation", name: "Plain" },
    { active: true, modality: "  consultation  ", name: "Padded" },
    { active: true, modality: "CONSULTATION", name: "Upper" },
    { active: true, modality: "", name: "Initial consultation" },
    { active: true, modality: "", name: "  Initial Consultation  " },
    { active: true, modality: "", name: "facial" },
    { active: true, modality: null, name: "Consultation intro" },
    { active: true, modality: "treatment", name: "Consultation-looking name" },
    { active: true, modality: " consultation ", name: "Nbsp padded" },
    { active: false, modality: "consultation", name: "Archived" },
    { active: null, modality: "consultation", name: "Unknown state" },
  ];
  it("returns the same verdict for every classification edge", async () => {
    const { isBookableByNewClient } = await import("@/lib/booking/consultation");
    for (const c of CASES) {
      const ts = isBookableByNewClient({
        name: c.name,
        modality: c.modality,
        active: c.active === true,
      });
      const sql = (
        await adminQuery(
          `select public.service_is_bookable_by_new_client($1, $2, $3) as ok`,
          [c.active, c.modality, c.name],
        )
      ).rows[0].ok;
      expect(
        sql,
        `TS/SQL disagree for active=${c.active} modality=${JSON.stringify(c.modality)} name=${JSON.stringify(c.name)}`,
      ).toBe(ts);
    }
  });
  it("both sides say YES to something and NO to something", async () => {
    const { isBookableByNewClient } = await import("@/lib/booking/consultation");
    const verdicts = CASES.map((c) =>
      isBookableByNewClient({ name: c.name, modality: c.modality, active: c.active === true }),
    );
    expect(verdicts).toContain(true);
    expect(verdicts).toContain(false);
  });
  it("admit_ locks the service row and consults the SQL twin", async () => {
    const def = (
      await adminQuery(
        `select pg_get_functiondef(p.oid) as def from pg_proc p
           join pg_namespace n on n.oid = p.pronamespace
          where n.nspname = 'public' and p.proname = 'admit_new_client_waitlist_entry'`,
      )
    ).rows[0].def as string;
    expect(def).toMatch(/from public\.services sv[\s\S]{0,300}for share/i);
    expect(def).toContain("service_is_bookable_by_new_client");
    expect(def).toContain("invalid_service");
  });
});
describe("the practitioner binding is a real production consumer", () => {
  it("the waitlist page renders #683's composer bound to the server action", () => {
    const page = stripComments(
      readFileSync("app/(app)/settings/waitlist/page.tsx", "utf8"),
    );
    expect(page).toContain("<InviteComposer");
    expect(page).toContain("<InviteOutcomeBoundary");
    expect(page).toContain("action={inviteToBookAction}");
    expect(page).toContain('from "@/components/waitlist/invite-outcome-boundary"');
    expect(page).not.toContain("action={inviteToBookFormAction}");
    expect(page.indexOf("<InviteOutcomeBoundary")).toBeLessThan(
      page.indexOf("visibleSections.map("),
    );
    expect(page.indexOf("visibleSections.map(")).toBeLessThan(
      page.indexOf("</InviteOutcomeBoundary>"),
    );
    expect(page).toContain('from "@/components/waitlist/invite-composer"');
    expect(page).toContain("INVITE_TO_BOOK_STATUSES.includes(row.status)");
    expect(page).toContain("admissionCommandAdapter.capabilities");
    expect(page).toMatch(
      /capabilities=\{\s*!invitesBlockedByAdmission\s*\?\s*admissionCommandAdapter\.capabilities\s*:\s*null\s*\}/,
    );
    expect(page).not.toMatch(/capabilities=\{\s*\{/);
    expect(page).not.toMatch(/from\("services"\)[\s\S]{0,200}eq\("active"/);
  });
  it("the action reaches the adapter, and nothing else parses the form", () => {
    const action = stripComments(
      readFileSync("app/(app)/settings/waitlist/invite-actions.ts", "utf8"),
    );
    expect(action).toContain("inviteSubmissionFromFormData");
    expect(action).toContain("admissionCommandAdapter.inviteToBook");
    expect(action).not.toMatch(/formData\.(get|getAll)\(/);
    expect(action).not.toMatch(/studio_id|actor_id|round_id|"role"/);
  });
  it("malformed submissions fail closed at the server boundary", async () => {
    const { inviteToBookAction } = await import(
      "@/app/(app)/settings/waitlist/invite-actions"
    );
    const base = () => {
      const fd = new FormData();
      fd.set("entry_id", "00000000-0000-0000-0000-000000000001");
      fd.set("service_id", "00000000-0000-0000-0000-000000000002");
      fd.set("window_days", "7");
      fd.set("allowed_days_preset", "every");
      fd.set("expires_in_hours", "72");
      return fd;
    };
    const badPreset = base();
    badPreset.set("allowed_days_preset", "mondays-ish");
    expect(await inviteToBookAction(badPreset)).toEqual({
      outcome: null,
      reason: "malformed_submission",
    });
    const emptyCustom = base();
    emptyCustom.set("allowed_days_preset", "custom");
    expect(await inviteToBookAction(emptyCustom)).toEqual({
      outcome: null,
      reason: "malformed_submission",
    });
    const vanished = base();
    vanished.set("service_id", "");
    expect((await inviteToBookAction(vanished)).outcome).toBeNull();
    for (const blank of ["   ", "\t", "\n", " ", " 　 "]) {
      const fd = base();
      fd.set("service_id", blank);
      expect(
        (await inviteToBookAction(fd)).outcome,
        `service_id=${JSON.stringify(blank)} must fail closed`,
      ).toBeNull();
    }
    const zwsp = base();
    zwsp.set("service_id", "​");
    const zwspOut = await inviteToBookAction(zwsp);
    expect(zwspOut.outcome?.state).not.toBe("committed");
    for (const [field, value] of [
      ["window_days", "0"],
      ["window_days", "999"],
    ] as const) {
      const fd = base();
      fd.set(field, value);
      expect(
        (await inviteToBookAction(fd)).outcome,
        `${field}=${value} must fail closed`,
      ).toBeNull();
    }
    for (const value of ["0", "9999", "168"]) {
      const fd = base();
      fd.set("expires_in_hours", value);
      const out = await inviteToBookAction(fd);
      expect(
        out.outcome,
        `expires_in_hours=${value} was treated as a malformed submission`,
      ).not.toBeNull();
      expect(out.outcome?.state).not.toBe("committed");
    }
    const noEntry = base();
    noEntry.set("entry_id", "");
    expect((await inviteToBookAction(noEntry)).outcome).toBeNull();
  });
  it("smuggled authority fields are never consulted", async () => {
    const { inviteToBookAction } = await import(
      "@/app/(app)/settings/waitlist/invite-actions"
    );
    const fd = new FormData();
    fd.set("entry_id", "00000000-0000-0000-0000-000000000001");
    fd.set("service_id", "00000000-0000-0000-0000-000000000002");
    fd.set("window_days", "7");
    fd.set("allowed_days_preset", "every");
    fd.set("expires_in_hours", "72");
    fd.set("studio_id", "11111111-1111-1111-1111-111111111111");
    fd.set("actor_id", "22222222-2222-2222-2222-222222222222");
    fd.set("role", "owner");
    fd.set("round_id", "33333333-3333-3333-3333-333333333333");
    fd.set("allowance", "999");
    const out = await inviteToBookAction(fd);
    expect(out.outcome?.state).not.toBe("committed");
  });
});
describe("initial invitation delivery", () => {
  it("admission and delivery are SEPARATE truths", async () => {
    const { __deliveryStateFromDispositionForTest: mapDisposition } = await import(
      "@/lib/waitlist/invite-to-book-adapter"
    );
    expect(mapDisposition("yes")).toBe("accepted");
    expect(mapDisposition("no")).toBe("refused");
    expect(mapDisposition("unknown")).toBe("unknown");
    expect(mapDisposition(undefined)).toBe("unknown");
    expect(mapDisposition("delivered")).toBe("unknown");
  });
  it("a delivery refusal can NEVER become an admission refusal", () => {
    const code = stripComments(readFileSync("lib/waitlist/invite-to-book-adapter.ts", "utf8"));
    const committedArm = code.slice(
      code.indexOf("const expiresAt = readString(row"),
      code.indexOf("async cancelInvitation"),
    );
    expect(committedArm.length).toBeGreaterThan(200);
    expect(committedArm).not.toContain('state: "refused"');
    expect(committedArm).not.toContain("INDETERMINATE_ADMISSION");
    expect(committedArm).toContain('state: "committed"');
    expect(code).toContain("Promise<DeliveryAttempt>");
    const attemptType = code.slice(
      code.indexOf("export type DeliveryAttempt = {"),
      code.indexOf("async function deliverInvitation"),
    );
    expect(attemptType).toContain("state: InvitationDeliveryState;");
    expect(attemptType).toContain("providerAttempted: boolean;");
    expect(attemptType).not.toContain("InvitationOutcome");
    expect(attemptType).not.toContain("committed");
    expect(attemptType).not.toContain("indeterminate");
  });
  it("the raw token reaches the invitation URL of its two channels and NOTHING else", () => {
    const code = stripComments(readFileSync("lib/waitlist/invite-to-book-adapter.ts", "utf8"));
    const committedArm = code.slice(
      code.indexOf("const expiresAt = readString(row"),
      code.indexOf("async cancelInvitation"),
    );
    expect(committedArm).toMatch(/await deliverInvitation\(\{/);
    expect(committedArm).toMatch(/\n\s*rawToken,/);
    expect(committedArm).toMatch(/return \{ state: "committed", expiresAt, delivery \};/);
    expect(committedArm).toMatch(/deliverInvitationSms\(\{ studio, invitationId, rawToken \}\)/);
    expect(code).toContain('readString(row, "raw_token")');
    const builder = "return `${getRequiredAppOrigin()}/invitation/${rawToken}`;";
    expect(code.split(builder).length - 1).toBe(1);
    expect([...code.matchAll(/invitationUrl: invitationUrlFor\(args\.rawToken\)/g)]).toHaveLength(2);
    const uses = [...code.matchAll(/rawToken/g)].length;
    expect(uses).toBeLessThanOrEqual(10);
    expect(code).not.toMatch(/console\.[a-z]+\([^)]*rawToken/);
    expect(code).not.toMatch(/(insert|update|upsert)[^\n]*rawToken/i);
    const returnsOfToken = code
      .split("\n")
      .filter((line) => /return[^\n]*rawToken/.test(line))
      .map((line) => line.trim());
    expect(returnsOfToken).toEqual([builder]);
    expect(code).not.toMatch(/throw[^\n]*rawToken/);
    const contract = readFileSync("lib/waitlist/invite-to-book-contract.ts", "utf8");
    const outcome = contract.slice(
      contract.indexOf("export type InvitationOutcome"),
      contract.indexOf("export const INDETERMINATE_ADMISSION"),
    );
    expect(outcome).not.toMatch(/token/i);
  });
  it("a LOST RPC answer is indeterminate, never a definite refusal", () => {
    const code = stripComments(readFileSync("lib/waitlist/invite-to-book-adapter.ts", "utf8"));
    const preCommit = code.slice(
      code.indexOf("let { data, error } = await admit();"),
      code.indexOf("const expiresAt = readString(row"),
    );
    expect(preCommit.length).toBeGreaterThan(50);
    expect(preCommit).toMatch(/if \(error\) return INDETERMINATE_ADMISSION;/);
    const withoutAbsentArm = preCommit.replace('return { state: "refused", code: "not_yet_available" };', "");
    expect(preCommit.match(/state: "refused"/g)?.length ?? 0).toBeLessThanOrEqual(1);
    expect(withoutAbsentArm).not.toContain('state: "refused"');
    // Security: a live invitation does not prove this attempt made it, so no answer may be inferred from invitation state.
    expect(preCommit).not.toMatch(/one_live_per_entry|\.from\(/);
  });
  it("BOTH instants come from the committed row, neither reconstructed", () => {
    const code = stripComments(readFileSync("lib/waitlist/invite-to-book-adapter.ts", "utf8"));
    expect(code).toContain('readString(row, "issued_at")');
    expect(code).toContain('readString(row, "expires_at")');
    expect(code).not.toMatch(/expiresAt[^\n]*-[^\n]*(ttl|TTL|expiresInHours)/);
    expect(code).not.toMatch(/issuedAt:\s*new Date\(\)/);
  });
});
// Security: the server-refusal list is a snapshot in the other branch; the live proof is owned here.
describe("the CURRENT 0193 admit_ vocabulary is fully mapped", () => {
  const ROOT = process.cwd();
  const SOURCES = [
    "0188_new_client_waitlist_invitations",
    "0189_waitlist_invitation_wall_clock_expiry",
    "0192_waitlist_recipient_proof_authority",
    "0193_waitlist_admission_authority",
  ].map((n) => readFileSync(`${ROOT}/supabase/migrations/${n}.sql`, "utf8"));
  function functionBody(name: string): string {
    let found = "";
    for (const sql of SOURCES) {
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
  function admitVocabulary(): Set<string> {
    const admitBody = functionBody("admit_new_client_waitlist_entry");
    const sentinels = new Set(
      [...admitBody.matchAll(/<>\s*'([a-z_]+)'/g)].map((m) => m[1]),
    );
    expect(sentinels, "admit_ must compare against its delegates' success codes")
      .toEqual(new Set(["ok", "claimed", "issued"]));
    const all = new Set([
      ...resultCodes("admit_new_client_waitlist_entry"),
      ...resultCodes("new_client_waitlist_resolve_owner"),
      ...resultCodes("claim_new_client_waitlist_entry"),
      ...resultCodes("issue_scoped_new_client_waitlist_invitation"),
    ]);
    for (const s of sentinels) all.delete(s);
    return all;
  }
  it("every current result maps to committed or refused — none falls through", async () => {
    const { ADMIT_SERVER_SUCCESS, ADMIT_REFUSAL_PRESENTATION } = await import(
      "@/lib/waitlist/invite-to-book-contract"
    );
    const { ADMIT_AUTHORITY_REFUSALS } = await import(
      "@/lib/waitlist/invite-to-book-adapter"
    );
    const vocabulary = admitVocabulary();
    expect(vocabulary.size).toBeGreaterThan(8);
    expect(vocabulary.has(ADMIT_SERVER_SUCCESS)).toBe(true);
    const mappedHere = new Set([
      ...Object.keys(ADMIT_REFUSAL_PRESENTATION),
      ...Object.keys(ADMIT_AUTHORITY_REFUSALS),
    ]);
    const unmapped = [...vocabulary]
      .filter((c) => c !== ADMIT_SERVER_SUCCESS)
      .filter((c) => !mappedHere.has(c))
      .sort();
    expect(unmapped, `unmapped 0193 results: ${unmapped.join(", ")}`).toEqual([]);
    expect(Object.keys(ADMIT_AUTHORITY_REFUSALS).sort()).toEqual([
      "not_a_member",
      "not_owner",
    ]);
  });
  it("a NEW server result would turn this RED — the control is load-bearing", async () => {
    const { ADMIT_REFUSAL_PRESENTATION } = await import(
      "@/lib/waitlist/invite-to-book-contract"
    );
    const { ADMIT_AUTHORITY_REFUSALS } = await import(
      "@/lib/waitlist/invite-to-book-adapter"
    );
    const presentationKeys: Record<string, unknown> = {
      ...ADMIT_REFUSAL_PRESENTATION,
      ...ADMIT_AUTHORITY_REFUSALS,
    };
    const withSynthetic = new Set([...admitVocabulary(), "synthetic_new_refusal"]);
    const unmapped = [...withSynthetic]
      .filter((c) => c !== "admitted")
      .filter((c) => !(c in presentationKeys));
    expect(unmapped).toContain("synthetic_new_refusal");
  });
  it("the adapter routes an unrecognised result to indeterminate, never refused", async () => {
    const { __refusalFromServerForTest } = await import(
      "@/lib/waitlist/invite-to-book-adapter"
    );
    expect(__refusalFromServerForTest("synthetic_new_refusal").state).toBe("indeterminate");
    expect(__refusalFromServerForTest(null).state).toBe("indeterminate");
    expect(__refusalFromServerForTest("round_full")).toEqual({
      state: "refused",
      code: "admission_round_full",
    });
    expect(__refusalFromServerForTest("not_owner")).toEqual({
      state: "refused",
      code: "not_owner",
    });
    expect(__refusalFromServerForTest("not_a_member")).toEqual({
      state: "refused",
      code: "not_a_member",
    });
    for (const foreign of ["not_removable", "not_requeueable", "already_active"]) {
      expect(
        __refusalFromServerForTest(foreign).state,
        `${foreign} is not an admit_ result and must not become a refusal`,
      ).toBe("indeterminate");
    }
  });
});
describe("B — the invite-to-book adapter binds #683's contract to 0193", () => {
  it("advertises only what it implements atomically", async () => {
    const { admissionCommandAdapter } = await import("@/lib/waitlist/invite-to-book-adapter");
    const caps = admissionCommandAdapter.capabilities;
    expect(caps.enforcesScope).toBe(true);
    expect(caps.canCancel).toBe(true);
    expect(caps.canResend).toBe(false);
    expect(caps.canReturnToWaitlist).toBe(false);
    expect(caps.canRemove).toBe(false);
  });
  it("exposes no Claim vocabulary to the practitioner surface", () => {
    const src = readFileSync("lib/waitlist/invite-to-book-adapter.ts", "utf8");
    const code = src
      .split("\n")
      .filter((l) => {
        const t = l.trim();
        return !t.startsWith("//") && !t.startsWith("*") && !t.startsWith("/*");
      })
      .join("\n");
    expect(code).not.toMatch(/\bclaimEntry\b|\bclaim_new_client_waitlist_entry\b/);
    expect(code).not.toMatch(/roundId|round_id|allowanceRemaining|consumptionCount/);
    expect(code).toContain("getCurrentPractitionerWithStudio");
    expect(code).not.toMatch(/input\.studioId|input\.actorUserId|input\.role/);
  });
  it("converts a windowDays duration in the STUDIO's timezone", async () => {
    const { __windowToDatesForTest } = await import("@/lib/waitlist/invite-to-book-adapter");
    const scope = { serviceId: "s", windowDays: 7, allowedWeekdays: null };
    const at = new Date("2026-09-11T02:00:00.000Z");
    expect(__windowToDatesForTest(scope, "America/Toronto", at).start).toBe("2026-09-10");
    expect(__windowToDatesForTest(scope, "Pacific/Auckland", at).start).toBe("2026-09-11");
    const utc = __windowToDatesForTest(scope, "UTC", at);
    expect(utc.start).toBe("2026-09-11");
    expect(utc.end).toBe("2026-09-17");
  });
  it("counts CALENDAR days across DST, not 24-hour blocks", async () => {
    const { __windowToDatesForTest } = await import("@/lib/waitlist/invite-to-book-adapter");
    const inclusiveDays = (start: string, end: string) => {
      let n = 1;
      let cursor = start;
      while (cursor < end) {
        const d = new Date(`${cursor}T12:00:00Z`);
        d.setUTCDate(d.getUTCDate() + 1);
        cursor = d.toISOString().slice(0, 10);
        n += 1;
      }
      return n;
    };
    const cases: Array<{ label: string; tz: string; at: string; start: string }> = [
      { label: "toronto-spring", tz: "America/Toronto", at: "2026-03-06T04:30:00.000Z", start: "2026-03-05" },
      { label: "toronto-fall", tz: "America/Toronto", at: "2026-10-29T04:30:00.000Z", start: "2026-10-29" },
      { label: "auckland-end", tz: "Pacific/Auckland", at: "2026-04-01T11:30:00.000Z", start: "2026-04-02" },
      { label: "auckland-begin", tz: "Pacific/Auckland", at: "2026-09-24T11:30:00.000Z", start: "2026-09-24" },
      { label: "kiritimati", tz: "Pacific/Kiritimati", at: "2026-03-04T10:30:00.000Z", start: "2026-03-05" },
      { label: "utc", tz: "UTC", at: "2026-03-05T23:30:00.000Z", start: "2026-03-05" },
    ];
    for (const N of [1, 7, 14, 30]) {
      for (const c of cases) {
        const { start, end } = __windowToDatesForTest(
          { serviceId: "s", windowDays: N, allowedWeekdays: null },
          c.tz,
          new Date(c.at),
        );
        expect(start, `${c.label} start`).toBe(c.start);
        expect(inclusiveDays(start, end), `${c.label} N=${N}`).toBe(N);
      }
    }
  });
  it("hands the corrected LOCAL dates to the weekday scope evaluator", async () => {
    const { __windowToDatesForTest } = await import("@/lib/waitlist/invite-to-book-adapter");
    const { start } = __windowToDatesForTest(
      { serviceId: "s", windowDays: 7, allowedWeekdays: [4] },
      "America/Toronto",
      new Date("2026-03-06T01:00:00.000Z"),
    );
    expect(start).toBe("2026-03-05");
    expect(new Date(`${start}T12:00:00Z`).getUTCDay()).toBe(4);
  });
  it("refuses bad product input — scope, TTL and weekdays — without widening", async () => {
    const { validateInviteInput } = await import("@/lib/waitlist/invite-to-book-adapter");
    const svc = "00000000-0000-0000-0000-000000000002";
    const ok = { serviceId: svc, windowDays: 7, allowedWeekdays: null } as const;
    const entryId = "00000000-0000-0000-0000-000000000001";
    const untyped = validateInviteInput as unknown as (i: unknown) => string | null;
    expect(untyped({ entryId, scope: { ...ok, serviceId: null } })).toBe(
      "scope_not_supported",
    );
    expect(untyped({ entryId, scope: { ...ok, serviceId: "" } })).toBe(
      "scope_not_supported",
    );
    expect(untyped({ entryId, scope: { ...ok, serviceId: "   " } })).toBe(
      "scope_not_supported",
    );
    expect(
      validateInviteInput({ entryId, scope: ok }),
      "a well-formed input must be accepted — there is no caller TTL to refuse",
    ).toBeNull();
    expect(
      validateInviteInput({ entryId, scope: { ...ok, allowedWeekdays: [] } }),
    ).toBe("invalid_input");
    expect(
      validateInviteInput({ entryId, scope: { ...ok, allowedWeekdays: [7] } }),
    ).toBe("invalid_input");
    expect(validateInviteInput({ entryId, scope: { ...ok, windowDays: 0 } })).toBe(
      "invalid_input",
    );
    expect(
      validateInviteInput({ entryId, scope: { ...ok, allowedWeekdays: [1, 3] } }),
    ).toBeNull();
  });
  it("checks AUTHORITY before input, so an unauthenticated caller learns nothing", async () => {
    const { admissionCommandAdapter } = await import("@/lib/waitlist/invite-to-book-adapter");
    const out = await admissionCommandAdapter.inviteToBook({
      entryId: "00000000-0000-0000-0000-000000000001",
      scope: {
        serviceId: "00000000-0000-0000-0000-000000000002",
        windowDays: 7,
        allowedWeekdays: null,
      },
    });
    expect(out.state).not.toBe("committed");
    if (out.state === "refused") {
      expect(out.code).not.toBe("scope_not_supported");
      expect(out.code).not.toBe("invalid_ttl");
      expect(out.code).not.toBe("invalid_input");
    }
  });
});
