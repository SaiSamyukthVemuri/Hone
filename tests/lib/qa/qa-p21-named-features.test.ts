import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { computeFitzpatrickEstimate, FITZ_QUESTION_KEYS } from "@/lib/intake/fitzpatrick";
import { isBookableByNewClient, isConsultationService } from "@/lib/booking/consultation";
import { isFreeConsultWaitlistOnlyReschedule } from "@/lib/booking/free-consult-reschedule-policy";
import { loadCommunicationNameForAppointment } from "@/lib/clients/communication-name-loader";

function answersSummingTo(total: number): Record<string, string> {
  const out: Record<string, string> = {};
  let left = total;
  for (const key of FITZ_QUESTION_KEYS) {
    const n = Math.min(4, left);
    out[key] = String(n);
    left -= n;
  }
  return out;
}

describe("QA-P21 skin analysis: Fitzpatrick estimate bands", () => {
  it.each([
    [0, "I"], [7, "I"], [8, "II"], [16, "II"], [17, "III"],
    [25, "III"], [26, "IV"], [30, "IV"], [31, "V-VI"], [40, "V-VI"],
  ] as const)("score %i maps to type %s", (score, type) => {
    expect(computeFitzpatrickEstimate(answersSummingTo(score))).toEqual({ score, type });
  });

  it("returns no estimate when any answer is missing, out of range or not a string", () => {
    const full = answersSummingTo(20);
    const missing: Record<string, string> = { ...full };
    delete missing.fitz_tan_speed;
    expect(computeFitzpatrickEstimate(missing)).toBeNull();
    expect(computeFitzpatrickEstimate({ ...full, fitz_tan_speed: "5" })).toBeNull();
    expect(computeFitzpatrickEstimate({ ...full, fitz_tan_speed: "-1" })).toBeNull();
    expect(computeFitzpatrickEstimate({ ...full, fitz_tan_speed: 3 })).toBeNull();
    expect(computeFitzpatrickEstimate({ ...full, fitz_tan_speed: "" })).toBeNull();
  });
});

describe("QA-P21 consultations: classification and free-consult reschedule policy", () => {
  beforeEach(() => vi.stubEnv("NEW_CLIENT_WAITLIST_STUDIO_SLUGS", "qa-studio"));
  afterEach(() => vi.unstubAllEnvs());

  it("classifies by modality first and falls back to the name only when modality is blank", () => {
    expect(isConsultationService({ modality: " Consultation ", name: "Intro" })).toBe(true);
    expect(isConsultationService({ modality: null, name: "Free CONSULTATION" })).toBe(true);
    expect(isConsultationService({ modality: "laser", name: "Laser consultation" })).toBe(false);
    expect(isBookableByNewClient({ modality: "consultation", name: "x", active: false })).toBe(false);
    expect(isBookableByNewClient({ modality: "consultation", name: "x", active: true })).toBe(true);
  });

  it("blocks reschedule only for a free consultation at a waitlist studio", () => {
    const free = { modality: "consultation", name: "Consult", price_cents: 0 };
    expect(isFreeConsultWaitlistOnlyReschedule({ studioSlug: "qa-studio", service: free })).toBe(true);
    expect(isFreeConsultWaitlistOnlyReschedule({ studioSlug: "other", service: free })).toBe(false);
    expect(isFreeConsultWaitlistOnlyReschedule({ studioSlug: "qa-studio", service: { ...free, price_cents: 2500 } })).toBe(false);
    expect(isFreeConsultWaitlistOnlyReschedule({ studioSlug: "qa-studio", service: { ...free, modality: "electrolysis" } })).toBe(false);
  });
});

describe("QA-P21 communication history: name used in client messages", () => {
  function adminReturning(result: Promise<unknown>) {
    const chain = { select: () => chain, eq: () => chain, maybeSingle: () => result };
    return { from: () => chain };
  }

  it("uses the client's preferred name when the appointment read succeeds", async () => {
    const admin = adminReturning(Promise.resolve({ data: { client: { name: "Alexandra Q", preferred_name: "Alex" } }, error: null }));
    await expect(loadCommunicationNameForAppointment(admin, "s1", "a1", "Alexandra Q")).resolves.toBe("Alex");
  });

  it("falls back to the stored name on error, missing client or a slow read", async () => {
    const err = adminReturning(Promise.resolve({ data: null, error: { message: "boom" } }));
    await expect(loadCommunicationNameForAppointment(err, "s1", "a1", "Stored")).resolves.toBe("Stored");
    const none = adminReturning(Promise.resolve({ data: { client: null }, error: null }));
    await expect(loadCommunicationNameForAppointment(none, "s1", "a1", "Stored")).resolves.toBe("Stored");
    const slow = adminReturning(new Promise(() => {}));
    await expect(loadCommunicationNameForAppointment(slow, "s1", "a1", "Stored", 20)).resolves.toBe("Stored");
  });
});
