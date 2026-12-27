import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/app/(app)/calendar/actions", () => ({ setVisitAftercareAction: vi.fn(), sendPostcareEmailAction: vi.fn() }));

const { parseServiceAftercare, serviceAftercareChoice, loadVisitAftercareView } = await import("@/lib/postcare/visit-aftercare");
const { VisitAftercareControl, visitAftercareSummary } = await import("@/components/appointment/visit-aftercare-control");
const { PostcareSection } = await import("@/components/appointment/postcare-section");

function form(entries: Record<string, string>) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(entries)) fd.set(k, v);
  return fd;
}

describe("service aftercare form", () => {
  it("leaves both columns alone when the fields are not on the form", () => {
    expect(parseServiceAftercare(form({ name: "Treatment" }))).toEqual({ include: false });
  });

  it("maps the three choices to studio (null), on and off, and blank text to null", () => {
    const parse = (choice: string, text = "") =>
      parseServiceAftercare(form({ postcare_auto_send: choice, postcare_aftercare_text: text }));
    expect(parse("studio")).toEqual({ include: true, columns: { postcare_aftercare_text: null, postcare_auto_send: null } });
    expect(parse("on", "  Ice it.  ")).toEqual({ include: true, columns: { postcare_aftercare_text: "Ice it.", postcare_auto_send: true } });
    expect(parse("off", "   ")).toEqual({ include: true, columns: { postcare_aftercare_text: null, postcare_auto_send: false } });
    expect(parse("")).toHaveProperty("error");
    expect(parse("false")).toHaveProperty("error");
    expect(parse("on", "a".repeat(5001))).toHaveProperty("error");
  });

  it("shows a service with nothing chosen as using the studio setting", () => {
    expect(serviceAftercareChoice(null)).toBe("studio");
    expect(serviceAftercareChoice(undefined)).toBe("studio");
    expect(serviceAftercareChoice(true)).toBe("on");
    expect(serviceAftercareChoice(false)).toBe("off");
  });
});

function db(result: { data?: unknown; error?: unknown }) {
  const q: Record<string, unknown> = {};
  q.select = () => q;
  q.eq = () => q;
  q.maybeSingle = async () => ({ data: result.data ?? null, error: result.error ?? null });
  return { from: () => q };
}
const STUDIO = { id: "s1", postcare_aftercare_text: "Studio care.", postcare_delivery_mode: "auto_on_complete" };
const NULL_ROW = { postcare_override_text: null, postcare_skipped_at: null, service: { postcare_aftercare_text: null, postcare_auto_send: null } };

describe("the visit preview uses the text the send would use", () => {
  it("visit text, then service text, then studio text", async () => {
    expect((await loadVisitAftercareView(db({ data: NULL_ROW }), "a1", STUDIO)).aftercareText).toBe("Studio care.");
    const service = await loadVisitAftercareView(db({ data: { ...NULL_ROW, service: { postcare_aftercare_text: "Service care.", postcare_auto_send: null } } }), "a1", STUDIO);
    expect(service).toMatchObject({ aftercareText: "Service care.", source: "service", editable: true });
    const visit = await loadVisitAftercareView(db({ data: { ...NULL_ROW, postcare_override_text: "Today only." } }), "a1", STUDIO);
    expect(visit).toMatchObject({ aftercareText: "Today only.", source: "visit", visitText: "Today only." });
  });

  it("hides the visit controls before 0511 is applied, and keeps the studio text", async () => {
    const view = await loadVisitAftercareView(db({ error: { code: "42703", message: "column appointments.postcare_override_text does not exist" } }), "a1", STUDIO);
    expect(view).toMatchObject({ aftercareText: "Studio care.", source: "studio", editable: false, autoSend: true });
  });

  it("a skipped visit does not send automatically", async () => {
    const view = await loadVisitAftercareView(db({ data: { ...NULL_ROW, postcare_skipped_at: "2026-08-10T12:00:00Z" } }), "a1", STUDIO);
    expect(view).toMatchObject({ skipped: true, autoSend: false });
    expect(visitAftercareSummary(view)).toBe("Automatic send skipped for this visit. You can still send it yourself.");
  });
});

const VIEW = { aftercareText: "Studio care.", source: "studio" as const, visitText: null, skipped: false, autoSend: true, editable: true };

describe("visit aftercare control", () => {
  it("offers edit and skip while automatic sending is on", () => {
    const html = renderToStaticMarkup(createElement(VisitAftercareControl, { appointmentId: "a1", view: VIEW }));
    expect(html).toContain("Sends automatically when completed. Uses your studio aftercare.");
    expect(html).toContain("Edit for this visit");
    expect(html).toContain("Skip automatic send");
  });

  it("offers no skip when nothing would send automatically", () => {
    const html = renderToStaticMarkup(createElement(VisitAftercareControl, { appointmentId: "a1", view: { ...VIEW, autoSend: false } }));
    expect(html).toContain("Sends only when you send it.");
    expect(html).not.toContain("Skip automatic send");
  });

  const section = (over: Record<string, unknown>) =>
    renderToStaticMarkup(createElement(PostcareSection, {
      appointmentId: "a1", studioName: "Sample Studio", studioEmail: null, studioTimezone: "America/Toronto",
      aftercareText: "Studio care.", warningSignsText: null, productRecommendationsText: null, reviewUrl: null, reviewPromptText: null,
      clientName: "Jordan Sample", serviceName: "Treatment", serviceModality: "electrolysis", startsAt: "2026-08-10T12:00:00Z",
      practitionerName: "Avery", postcareEmailSentAt: null, postcareEmailSendAttempts: 0, postcareEmailClaimedAt: null,
      postcareEmailFailedAt: null, isOwner: true, clientEmail: "jordan@example.test", appointmentStatus: "confirmed", visit: VIEW,
      ...over,
    }));

  it("is usable before the visit is completed, so an automatic send can still be skipped", () => {
    const html = section({});
    expect(html).toContain('data-testid="visit-aftercare"');
    expect(html).toContain('data-testid="postcare-not-completed"');
  });

  it("does not promise an automatic send for a consultation, which is never sent automatically", () => {
    const html = section({ serviceModality: "consultation" });
    expect(html).toContain("Sends only when you send it. Uses your studio aftercare.");
    expect(html).toContain("Edit for this visit");
    expect(html).not.toMatch(/Sends automatically|Skip automatic send/);
  });

  it("shows a completed visit as not sent, and a failed send with its button, so staff can send it", () => {
    const waiting = section({ appointmentStatus: "completed" });
    expect(waiting).toContain("Not sent yet. Uses your studio aftercare.");
    expect(waiting).not.toContain("Sends automatically");
    const failed = section({ appointmentStatus: "completed", postcareEmailFailedAt: "2026-08-10T13:00:00Z", postcareEmailSendAttempts: 1 });
    expect(failed).toContain("Postcare send failed. Try again.");
    expect(failed).toMatch(/<button[^>]*>[^<]*[Ss]end/);
  });

  it("disappears once aftercare was sent, when there is no client email, or before 0511", () => {
    expect(section({ postcareEmailSentAt: "2026-08-10T13:00:00Z", appointmentStatus: "completed" })).not.toContain('data-testid="visit-aftercare"');
    expect(section({ clientEmail: null })).not.toContain('data-testid="visit-aftercare"');
    expect(section({ visit: { ...VIEW, editable: false } })).not.toContain('data-testid="visit-aftercare"');
    expect(section({ visit: undefined })).not.toContain('data-testid="visit-aftercare"');
  });
});
