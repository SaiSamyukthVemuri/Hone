import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { finishPostcareSettings, type VisitAftercareView } from "@/lib/postcare/visit-aftercare";
import { autoPostcareNote } from "@/lib/sessions/finish-appointment";
import { shouldAutoSendPostcare } from "@/app/(app)/calendar/postcare-auto-send";

const STUDIO = { postcare_delivery_mode: "auto_on_complete", postcare_aftercare_text: "Studio care." };
const VIEW: VisitAftercareView = { aftercareText: "Studio care.", source: "studio", visitText: null, skipped: false, autoSend: true, editable: true };

function note(settings: ReturnType<typeof finishPostcareSettings>) {
  const eligibility = shouldAutoSendPostcare({
    deliveryMode: settings.deliveryMode,
    status: "completed",
    serviceModality: "electrolysis",
    clientEmail: "client@example.test",
    aftercareText: settings.aftercareText,
  });
  return autoPostcareNote(settings.deliveryMode, "ready", eligibility);
}

describe("the session finish summary uses the visit's resolved aftercare settings", () => {
  it("promises no automatic send for a skipped visit", () => {
    expect(note(finishPostcareSettings(STUDIO, { ...VIEW, skipped: true, autoSend: false }))).toBeNull();
  });

  it("promises no automatic send when the service turns it off", () => {
    expect(note(finishPostcareSettings(STUDIO, { ...VIEW, autoSend: false }))).toBeNull();
  });

  it("counts service text as configured when the studio has none", () => {
    const settings = finishPostcareSettings(
      { postcare_delivery_mode: "auto_on_complete", postcare_aftercare_text: null },
      { ...VIEW, aftercareText: "Service care.", source: "service" },
    );
    expect(settings).toEqual({ deliveryMode: "auto_on_complete", aftercareText: "Service care.", configured: true });
    expect(note(settings)).not.toBeNull();
  });

  it("keeps the studio settings when the session has no visit", () => {
    expect(finishPostcareSettings(STUDIO, null)).toEqual({ deliveryMode: "auto_on_complete", aftercareText: "Studio care.", configured: true });
    expect(finishPostcareSettings({ postcare_delivery_mode: "manual", postcare_aftercare_text: "  " }, null).configured).toBe(false);
  });

  it("the session page reads postcare settings only through the resolved helper", () => {
    const page = readFileSync("app/(app)/clients/[id]/sessions/[sessionId]/page.tsx", "utf8");
    expect(page).toContain("finishPostcareSettings(studio, visitAftercare)");
    expect(page).not.toMatch(/studio\.postcare_delivery_mode|studio\.postcare_aftercare_text\.trim/);
  });
});
