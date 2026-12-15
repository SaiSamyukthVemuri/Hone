import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { finishBookingAction } from "@/app/book/[slug]/visit/finish/actions";
import { generateIntakeToken, verifyIntakeToken } from "@/lib/intake/tokens";

const state = vi.hoisted(() => ({
  intakeId: "intake-1", revision: 7, saved: false, issue: vi.fn(), submit: vi.fn(), book: vi.fn(), eq: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/booking/booking-access", () => ({ requireBookingAccessForAction: async () => ({
  ok: true, session: { kind: "portal", studioId: "studio", clientId: "client", holdId: null },
}) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({
  from: () => ({
    select() { return this; },
    eq(key: string, value: string) { state.eq(key, value); return this; },
    is() { return this; },
    order() { return this; },
    limit() { return this; },
    async maybeSingle() { return { data: { id: state.intakeId, status: "in_progress" }, error: null }; },
  }),
}) }));
vi.mock("@/lib/booking/holds", () => ({ loadOpenHold: async () => ({ ok: true, hold: { id: "hold" } }) }));
vi.mock("@/lib/booking/required-steps", () => ({ loadPendingBookingSteps: async () => ({
  ok: true, steps: { intake: !state.saved, consents: [], card: false },
}) }));
vi.mock("@/lib/intake/queries", () => ({ ensureIntakeForClient: state.issue }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://hone.test" }));
vi.mock("@/lib/consent/sign-consent-form", () => ({ recordConsentSignature: vi.fn() }));
vi.mock("@/app/intake/[token]/actions", () => ({ submitBookingIntakeAction: state.submit }));
vi.mock("@/app/portal/rebook-actions", () => ({ bookAnotherAppointmentAction: state.book }));

function submittedForm(intakeId: string, revision = "7") {
  const form = new FormData();
  form.set("holdId", "hold");
  form.set("signature_name", "Synthetic Client");
  form.set("policy_accepted", "true");
  form.set("accuracy_confirmed", "true");
  form.set("intake_responses", JSON.stringify({ question: "answer" }));
  form.set("intake_revision", revision);
  form.set("intake_token", generateIntakeToken(intakeId, new Date(Date.now() + 60_000)));
  return form;
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("INTAKE_SIGNING_SECRET", "synthetic-test-signing-secret-not-a-credential");
  state.intakeId = "intake-1";
  state.revision = 7;
  state.saved = false;
  state.issue.mockImplementation(async () => {
    state.revision += 1;
    return { url: `https://hone.test/intake/${generateIntakeToken(state.intakeId, new Date(Date.now() + 60_000))}` };
  });
  state.submit.mockImplementation(async ({ token, expectedRevision }) => {
    const proof = verifyIntakeToken(token);
    if (!proof.ok || proof.intake_id !== state.intakeId || Number(expectedRevision) !== state.revision) {
      return { ok: false, error: "The intake revision no longer matches." };
    }
    state.saved = true;
    return { ok: true };
  });
  state.book.mockResolvedValue({ ok: true });
});

afterEach(() => vi.unstubAllEnvs());

describe("booking a held visit that still needs intake", () => {
  it("submits the rendered intake at its revision and confirms the hold", async () => {
    const form = submittedForm("intake-1");
    await expect(finishBookingAction(form)).resolves.toEqual({ ok: true });
    expect(state.submit).toHaveBeenCalledWith({ token: form.get("intake_token"), expectedRevision: "7", responses: { question: "answer" }, holdId: "hold" });
    expect(state.issue).not.toHaveBeenCalled();
    expect(state.eq).toHaveBeenCalledWith("studio_id", "studio");
    expect(state.eq).toHaveBeenCalledWith("client_id", "client");
    expect(state.book).toHaveBeenCalledOnce();
  });

  it("refuses an older or unrelated signed intake even if the revisions match", async () => {
    const result = await finishBookingAction(submittedForm("different-intake"));
    expect(result.ok).toBe(false);
    expect(state.submit).not.toHaveBeenCalled();
    expect(state.book).not.toHaveBeenCalled();
  });

  it("keeps conflict protection for a real intervening write", async () => {
    state.revision = 8;
    const result = await finishBookingAction(submittedForm("intake-1"));
    expect(result).toMatchObject({ ok: false, error: "The intake revision no longer matches." });
    expect(state.book).not.toHaveBeenCalled();
  });
});
