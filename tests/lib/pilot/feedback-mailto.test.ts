import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildPilotFeedbackMailto,
  PILOT_FEEDBACK_EMAIL,
  pilotSurfaceLabel,
  type PilotIntent,
  type PilotSurface,
} from "@/lib/pilot/feedback-mailto";
const SURFACES: PilotSurface[] = [
  "before_today",
  "daily_prep",
  "follow_up_assistant",
];
const INTENTS: PilotIntent[] = ["useful", "not_useful", "general"];
function decoded(surface: PilotSurface, intent: PilotIntent): string {
  return decodeURIComponent(buildPilotFeedbackMailto(surface, intent));
}
describe("buildPilotFeedbackMailto", () => {
  it("always targets the configured support address with a subject and body", () => {
    for (const surface of SURFACES) {
      for (const intent of INTENTS) {
        const href = buildPilotFeedbackMailto(surface, intent);
        expect(href.startsWith(`mailto:${PILOT_FEEDBACK_EMAIL}?`)).toBe(true);
        expect(href).toMatch(/subject=/);
        expect(href).toMatch(/body=/);
      }
    }
    expect(PILOT_FEEDBACK_EMAIL).toBe("hello@hone.care");
  });
  it("identifies the surface safely and records the sentiment", () => {
    expect(decoded("before_today", "useful")).toMatch(
      /subject=Hone feedback: Before Today/,
    );
    expect(decoded("daily_prep", "useful")).toMatch(/Feedback: useful/);
    expect(decoded("follow_up_assistant", "not_useful")).toMatch(
      /Feedback: not really/,
    );
    expect(pilotSurfaceLabel("follow_up_assistant")).toBe("Follow-up Assistant");
  });

  it("never includes client-sensitive or system-sensitive data", () => {
    for (const surface of SURFACES) {
      for (const intent of INTENTS) {
        const href = decoded(surface, intent);
        expect(href).not.toMatch(/@(?!hone\.care)/);
        expect(href).not.toMatch(/\bclient\b|\bphone\b|\baddress\b|\bdob\b|date of birth/i);
        expect(href).not.toMatch(/tolerance|reaction|probe|aftercare|caution|next.session|treatment note/i);
        expect(href).not.toMatch(/exposure|stripe|payment|charge|refund|token|audit|session_id|appointment_id/i);
        expect(href).not.toMatch(/refer a friend|invite your contacts|claim your reward|compliance score/i);
      }
    }
  });
  it("the body is empty of recorded data by default (only a placeholder)", () => {
    const href = decoded("daily_prep", "useful");
    expect(href).toMatch(/\(Add any details here\.\)/);
  });
});
describe("Pilot Love Loop: source pins (helper + components)", () => {
  const HELPER = readFileSync(
    join(process.cwd(), "lib/pilot/feedback-mailto.ts"),
    "utf8",
  );
  const PROMPT = readFileSync(
    join(process.cwd(), "app/(app)/dashboard/pilot-feedback-prompt.tsx"),
    "utf8",
  );
  it("adds no automated send / contact access / AI / referral automation", () => {
    for (const src of [HELPER, PROMPT]) {
      const executable = src
        .split("\n")
        .filter((l) => !l.trim().startsWith("//"))
        .join("\n");
      expect(executable).not.toMatch(
        /sendEmail|sendSms|resend|nodemailer|fetch\(|anthropic|openai|gemini|navigator\.contacts|referral|invite|tracking/i,
      );
      expect(executable).not.toMatch(/\.insert\(|\.update\(|\.delete\(|paymentIntent|charge\(|refund/i);
    }
  });
  it("the feedback prompt is link-only (mailto anchors, no client JS)", () => {
    expect(PROMPT).not.toMatch(/"use client"|onClick|<button|<form|action=/);
    expect(PROMPT).toMatch(/href=\{buildPilotFeedbackMailto/);
  });
  it("the prompt copy is quiet and optional, never a growth/referral nag", () => {
    expect(PROMPT).toMatch(/Was this useful\?/);
    expect(PROMPT).toMatch(/Not really/);
    expect(PROMPT).not.toMatch(
      /refer a friend|invite your contacts|help us grow|claim your reward|share client/i,
    );
  });
});
