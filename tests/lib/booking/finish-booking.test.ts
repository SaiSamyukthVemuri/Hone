import { describe, expect, it, vi } from "vitest";
import { CARD_NOT_READY, finishBooking, FORMS_CHANGED, INTAKE_SAVED_SIGN_FAILED, type FinishBookingDeps } from "@/lib/booking/finish-booking";
import type { BookingConsentTemplate, PendingBookingSteps } from "@/lib/booking/required-steps-rules";

const t = (id: string): BookingConsentTemplate => ({ id, title: id, description: null, body: "b", form_type: "treatment_consent", version: 1, templateHash: `h-${id}` });
const steps = (intake: boolean, consents: BookingConsentTemplate[], card = false): { ok: true; steps: PendingBookingSteps } => ({
  ok: true,
  steps: { intake, consents, card, complete: !intake && consents.length === 0 && !card },
});
const booked = { ok: true as const, booked: "yes" };

function deps(over: Partial<FinishBookingDeps<typeof booked>> & { sequence?: ReturnType<typeof steps>[] }): FinishBookingDeps<typeof booked> & { calls: string[] } {
  const calls: string[] = [];
  const seq = [...(over.sequence ?? [steps(false, [])])];
  return {
    calls,
    loadSteps: vi.fn(async () => { calls.push("load"); return seq.length > 1 ? seq.shift()! : seq[0]!; }),
    submitIntake: over.submitIntake ?? vi.fn(async () => { calls.push("submit"); return { ok: true as const }; }),
    sign: over.sign ?? vi.fn(async () => { calls.push("sign"); return { ok: true as const }; }),
    book: over.book ?? vi.fn(async () => { calls.push("book"); return booked; }),
  };
}

describe("finishBooking", () => {
  it("submits the intake, re-reads what is owed, signs it, then books", async () => {
    const d = deps({ sequence: [steps(true, [t("a"), t("b")]), steps(false, [t("b")])] });
    const r = await finishBooking({ offered: new Map([["b", "h-b"]]), intakeReady: true }, d);
    expect(r).toEqual(booked);
    expect(d.calls).toEqual(["load", "submit", "load", "sign", "book"]);
    expect(d.sign).toHaveBeenCalledWith([t("b")]);
  });

  it("refuses to book while the intake is owed and the page has none ready", async () => {
    const d = deps({ sequence: [steps(true, [])] });
    const r = await finishBooking({ offered: new Map(), intakeReady: false }, d);
    expect(r).toMatchObject({ ok: false });
    expect(d.calls).toEqual(["load"]);
  });

  it("when the intake submits but signing fails, says the intake is saved and that nothing is booked", async () => {
    const d = deps({
      sequence: [steps(true, [t("a")]), steps(false, [t("a")])],
      sign: vi.fn(async () => ({ ok: false as const, error: "insert failed" })),
    });
    const r = await finishBooking({ offered: new Map([["a", "h-a"]]), intakeReady: true }, d);
    expect(r).toEqual({ ok: false, error: INTAKE_SAVED_SIGN_FAILED, intakeSaved: true });
    expect(d.book).not.toHaveBeenCalled();
  });

  it("on retry reuses the submitted intake: it is not submitted a second time", async () => {
    const d = deps({ sequence: [steps(false, [t("a")])] });
    const r = await finishBooking({ offered: new Map([["a", "h-a"]]), intakeReady: true }, d);
    expect(r).toEqual(booked);
    expect(d.submitIntake).not.toHaveBeenCalled();
  });

  it("a refused booking, also on a retry, still says that the intake is saved", async () => {
    const refused = { ok: false as const, error: "That time is no longer available." };
    for (const sequence of [[steps(true, []), steps(false, [])], [steps(false, [])]]) {
      const d = { ...deps({ sequence }), book: vi.fn(async () => refused) };
      expect(await finishBooking({ offered: new Map(), intakeReady: true }, d)).toEqual({ ...refused, intakeSaved: true });
    }
  });

  it("a retry after a partial signing failure is not 'forms changed': forms already signed are simply no longer owed", async () => {
    const d = deps({ sequence: [steps(false, [t("b")])] });
    const r = await finishBooking({ offered: new Map([["a", "h-a"], ["b", "h-b"]]), intakeReady: false }, d);
    expect(r).toEqual(booked);
    expect(d.sign).toHaveBeenCalledWith([t("b")]);
  });

  it("says the forms changed when something owed was not on the page, or its text changed", async () => {
    for (const offered of [new Map([["a", "h-a"]]), new Map([["a", "h-a"], ["b", "old"]])]) {
      const d = deps({ sequence: [steps(false, [t("a"), t("b")])] });
      expect(await finishBooking({ offered, intakeReady: false }, d)).toEqual({ ok: false, error: FORMS_CHANGED, intakeSaved: false });
      expect(d.sign).not.toHaveBeenCalled();
    }
  });

  it("does not confirm while the studio's card requirement is still unmet", async () => {
    const d = deps({ sequence: [steps(false, [], true)] });
    expect(await finishBooking({ offered: new Map(), intakeReady: false }, d)).toEqual({ ok: false, error: CARD_NOT_READY, intakeSaved: false });
    expect(d.book).not.toHaveBeenCalled();
  });
});
