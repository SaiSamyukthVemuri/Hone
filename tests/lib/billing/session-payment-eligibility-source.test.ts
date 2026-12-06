import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const HELPER_PATH = path.resolve(
  __dirname,
  "../../../lib/billing/session-payment-eligibility.ts",
);
const HELPER = readFileSync(HELPER_PATH, "utf8");

const TYPES_PATH = path.resolve(
  __dirname,
  "../../../lib/billing/session-payment-types.ts",
);
const TYPES = readFileSync(TYPES_PATH, "utf8");

describe("getSessionPaymentEligibility: server boundary + admin client", () => {
  it("imports 'server-only' to lock the helper out of client trees", () => {
    expect(HELPER).toMatch(/^import "server-only";/);
  });

  it("uses createAdminClient (not the RLS client)", () => {
    expect(HELPER).toMatch(/createAdminClient/);
  });

  it("uses inferStripeLivemode to scope the card lookup", () => {
    expect(HELPER).toMatch(/inferStripeLivemode\(\)/);
  });
});

describe("getSessionPaymentEligibility: chargeability proxy (Audit 1)", () => {
  it("session lookup is scoped by (studio_id, session_id)", () => {
    expect(HELPER).toMatch(
      /\.from\("sessions"\)[\s\S]{0,400}\.eq\("studio_id",\s*args\.studioId\)[\s\S]{0,200}\.eq\("id",\s*args\.sessionId\)|\.from\("sessions"\)[\s\S]{0,400}\.eq\("id",\s*args\.sessionId\)[\s\S]{0,200}\.eq\("studio_id",\s*args\.studioId\)/,
    );
  });

  it("the chargeability proxy reads sessions.started_at and appointments.status", () => {
    expect(HELPER).toMatch(/started_at/);
    expect(HELPER).toMatch(/appointment\.status !== "completed"|appointmentSummary\.status !== "completed"/);
  });

  it("rejects a session without an appointment link with a freeform-specific message", () => {
    expect(HELPER).toMatch(/Freeform-session payments are not supported in v1/);
  });

  it("rejects an unstarted session before checking the appointment status", () => {
    expect(HELPER).toMatch(/Session has not started yet/);
  });
});

describe("getSessionPaymentEligibility: card + authorization gates", () => {
  it("requires an active client_payment_methods row for (studio, client, livemode)", () => {
    const block =
      HELPER.match(
        /\.from\("client_payment_methods"\)[\s\S]*?\.maybeSingle\(\)/,
      )?.[0] ?? "";
    expect(block).toMatch(/\.eq\("studio_id",\s*args\.studioId\)/);
    expect(block).toMatch(/\.eq\("client_id",\s*clientId\)/);
    expect(block).toMatch(/\.eq\("status",\s*"active"\)/);
    expect(block).toMatch(/\.eq\("stripe_livemode",\s*livemode\)/);
  });

  it("the card-missing message tells the practitioner what to do", () => {
    expect(TYPES).toMatch(
      /NO_CARD_ON_FILE_REASON\s*=\s*"Client must add a card on file before a session payment can be prepared\."/,
    );
    expect(HELPER).toMatch(/reasons\.push\(NO_CARD_ON_FILE_REASON\)/);
  });

  it("uses the PR #177 charge-ready helper (which wraps the PR #170 base)", () => {
    expect(HELPER).toMatch(
      /import \{ getChargeReadyCardAuthorizationStatus \} from "@\/lib\/consent\/current-card-authorization"/,
    );
    expect(HELPER).toMatch(
      /getChargeReadyCardAuthorizationStatus\(\{[\s\S]{0,100}studioId/,
    );
  });

  it("dispatches on all four card-auth kinds with distinct messages", () => {
    const kinds = HELPER.match(
      /case "no_live_template"[\s\S]*?break;[\s\S]*?case "unsigned"[\s\S]*?break;[\s\S]*?case "signed_out_of_date"[\s\S]*?break;[\s\S]*?case "signed_current"[\s\S]*?break;/,
    );
    expect(kinds).not.toBeNull();
    expect(HELPER).toMatch(/Card authorization template is not configured/);
    expect(HELPER).toMatch(/Card authorization is not signed/);
    expect(HELPER).toMatch(/Card authorization on file is out of date/);
  });
});

describe("getSessionPaymentEligibility: studio Stripe settings", () => {
  it("reads studio_payment_settings scoped by studio_id", () => {
    expect(HELPER).toMatch(
      /\.from\("studio_payment_settings"\)[\s\S]{0,400}\.eq\("studio_id",\s*args\.studioId\)/,
    );
  });

  it("requires studio settings mode to match the deployment mode (PR #323)", () => {
    expect(HELPER).toMatch(/settings\.stripe_livemode !== livemode/);
    expect(HELPER).not.toMatch(/settings\.stripe_livemode !== false/);
  });

  it("requires stripe_account_status === 'enabled'", () => {
    expect(HELPER).toMatch(/settings\.stripe_account_status !== "enabled"/);
  });
});

describe("getSessionPaymentEligibility: duplicate attempt check", () => {
  it("reads payment_charge_attempts scoped by studio + session + reason", () => {
    expect(HELPER).toMatch(
      /\.from\("payment_charge_attempts"\)[\s\S]{0,1500}\.eq\("studio_id",\s*args\.studioId\)[\s\S]{0,400}\.eq\("session_id",\s*sessionSummary\.id\)[\s\S]{0,400}\.eq\("charge_reason",\s*"session_payment"\)/,
    );
  });

  it("the active-status set matches the partial unique index from migration 0073", () => {
    expect(HELPER).toMatch(
      /blockingStatuses[\s\S]{0,200}"ready"[\s\S]{0,40}"pending_stripe"[\s\S]{0,40}"succeeded"/,
    );
  });

  it("blocks with a duplicate-message when an active attempt exists", () => {
    expect(HELPER).toMatch(
      /A session payment attempt is already prepared for this session/,
    );
  });
});

describe("session-payment-types: constants and shape", () => {
  it("amount ceiling is 200_000 cents ($2,000 CAD), matching the table CHECK", () => {
    expect(TYPES).toMatch(/SESSION_PAYMENT_AMOUNT_CEILING_CENTS = 200_000/);
  });

  it("internal note ceiling is 1000 characters", () => {
    expect(TYPES).toMatch(/SESSION_PAYMENT_INTERNAL_NOTE_MAX_LENGTH = 1000/);
  });

  it("the eligibility result is a discriminated union on `eligible`", () => {
    expect(TYPES).toMatch(/eligible: true;/);
    expect(TYPES).toMatch(/eligible: false;/);
    expect(TYPES).toMatch(/blockingReasons: string\[\]/);
  });

  it("the eligible branch carries Stripe lineage stamped on the row", () => {
    expect(TYPES).toMatch(/stripeAccountId: string/);
    expect(TYPES).toMatch(/stripeCustomerId: string/);
    expect(TYPES).toMatch(/stripePaymentMethodId: string/);
  });
});
