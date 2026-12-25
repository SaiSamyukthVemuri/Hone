// @vitest-environment jsdom
import { act, createElement as h, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { actAsBrowser, actAsServer, freezeNow } from "../helpers/browser-clock";
import { inStudio } from "../helpers/studio-shell";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), usePathname: () => "/calendar", useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/app/(app)/calendar/actions", () => ({}));
vi.mock("@/app/(app)/calendar/move-appointment-actions", () => ({}));
vi.mock("@/app/(app)/calendar/calendar-block-actions", () => ({}));
vi.mock("@/app/(app)/clients/[id]/images/actions", () => ({}));
vi.mock("@/app/(app)/clients/[id]/intake/actions", () => ({}));
vi.mock("@/app/(app)/clients/[id]/intake/StartAssistedIntakeButton", () => ({ StartAssistedIntakeButton: () => null }));
vi.mock("@/components/signed-consent-viewer", () => ({ SignedConsentViewer: () => null }));

const { FormattedDateTime } = await import("@/components/formatted-date-time");
const { ConsultationNotesCard } = await import("@/components/consultation-notes-card");
const { PostcareSendButton } = await import("@/app/(app)/calendar/PostcareSendButton");
const { LastTreatmentMemoryCard } = await import("@/components/last-treatment-memory-card");
const { NoteDraftStatus } = await import("@/components/note-draft-status");
const { LastVisitCard } = await import("@/components/last-visit-card");
const { ClinicalNotesSummary } = await import("@/components/clinical-notes-summary");
const { HealthTab } = await import("@/app/(app)/clients/[id]/_profile/tabs/HealthTab");
const { TreatmentImagesManager } = await import("@/app/(app)/clients/[id]/images/TreatmentImagesManager");
const { DayColumn } = await import("@/app/(app)/calendar/DayColumn");
const { PortalAppointments } = await import("@/app/portal/PortalOverview");

const STUDIO = "America/Toronto";
const AT = "2026-12-10T03:30:00.000Z";
const DAY = "Dec 9, 2026";
const HOUR = "10:30 PM";
const NOTE_DAY = "2026-12-09T00:00:00+00:00";
const clinicalNote = { id: "n", kind: "consultation", body: "Synthetic", areas: [], occurred_at: NOTE_DAY, author_name: "Synthetic", created_at: AT };
const notes = { consultation: { latest: clinicalNote, total: 1 }, skin_hair_analysis: { latest: { ...clinicalNote, kind: "skin_hair_analysis" }, total: 1 } };
const photo = {
  id: "i", clientScope: false, visitPhoto: true, captureStage: null, sessionDate: AT, createdAt: AT, previewUrl: null, thumbUrl: null, scopeLabel: "Session photo",
  areaLabel: null, note: null, details: { title: "", note: "", kind: "", takenOn: "" }, history: null,
};

const SCREENS: [string, () => ReactElement, string[]][] = [
  ["appointment: time of the visit", () => h(FormattedDateTime, { iso: AT }), [DAY, HOUR]],
  ["appointment: consultation notes", () => h(ConsultationNotesCard, { clientId: "c", isConsultation: true, summary: notes } as never), [DAY]],
  ["appointment: aftercare sent", () => h(PostcareSendButton, { appointmentId: "a", alreadySentAt: AT, failedAt: null, sending: false, sendAttempts: 1 } as never), [DAY, HOUR]],
  ["chart: last treatment", () => h(LastTreatmentMemoryCard, {
    clientId: "c", notesHref: "/n", memory: {
      sessionId: "s", startedAt: AT, modality: "electrolysis", areaHeadline: "Chin", totalMinutes: 15, totalHairs: null, areas: [], watchLines: [], plan: null,
      consultationNote: { occurredAt: NOTE_DAY, excerpt: "Synthetic", truncated: false, authorName: null, total: 1 }, skinHairNote: null, blocklessNote: null, supersededByEmptySession: false,
    },
  } as never), [DAY]],
  ["chart: note draft", () => h(NoteDraftStatus, { state: { phase: "saved", savedAt: AT }, restoredAt: null } as never), ["22:30"]],
  ["client: last charted treatment", () => h(LastVisitCard, {
    clientId: "c", sessionId: "s", startedAt: AT, modality: "electrolysis", performerName: null, aftercareExplainedAt: null, totalMinutes: 15,
    isLatestSession: true, summary: null, unavailable: false, timeZone: STUDIO,
  }), [DAY, HOUR]],
  ["client: consultation and skin", () => h(ClinicalNotesSummary, { clientId: "c", consultation: notes.consultation, skinHair: notes.skin_hair_analysis } as never), [DAY]],
  ["client: health and forms", () => h(HealthTab, {
    clientId: "c", clientName: "Synthetic", clientHasEmail: true, timeZone: STUDIO, intake: null, submittedIntake: null, cautions: null, fitzpatrickConfirmed: "Not set",
    fitzpatrickSelfReported: "Not completed", clinicalNotes: notes, consentTemplates: [], latestSignatures: [], consentUnavailable: false, nowMs: Date.parse(AT),
  } as never), [DAY]],
  ["client: photos", () => h(TreatmentImagesManager, { clientId: "c", images: [photo], sessionOptions: [] } as never), ["Session " + DAY, HOUR]],
  ["calendar: day", () => h(DayColumn, {
    date: "2026-12-09", timedBlocks: [], recurringBreaks: [], blocked: false, tz: STUDIO, timeFormat: "12h", isOwner: true, practitionerCapacityEnabled: false,
    currentPractitionerId: "owner", currentPractitionerName: "Owner", clients: [], services: [], isToday: false, availability: null, closedDay: false,
    appts: [{
      id: "a", starts_at: AT, ends_at: "2026-12-10T04:15:00.000Z", duration_minutes: 45, status: "confirmed", client: { id: "c", name: "Mo" },
      practitioner: { id: "owner", color: "sky", display_name: "Owner" }, service: { id: "t", name: "Treatment" },
    }],
  } as never), [HOUR]],
  ["portal: next visits", () => h(PortalAppointments, {
    upcoming: [{ id: "a", startsAt: AT, endsAt: "2026-12-10T04:15:00.000Z", durationMinutes: 45, serviceName: "Treatment" }], studioName: "Studio", timezone: STUDIO, title: "Visits",
  } as never), ["December 9, 2026", HOUR]],
];

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  freezeNow();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  actAsServer();
  vi.useRealTimers();
});

describe.each(["Asia/Tokyo", "America/Vancouver"])("a Toronto studio on a device in %s", (device) => {
  it.each(SCREENS)("%s", async (_name, screen, wanted) => {
    actAsBrowser(STUDIO, STUDIO, device);
    expect(new Date(AT).getHours()).not.toBe(22);
    await act(async () => root.render(inStudio(STUDIO, screen())));
    const shown = host.textContent!.replace(/\s/g, " ");
    for (const text of wanted) expect(shown).toContain(text);
    expect(shown).not.toMatch(/Dec(ember)? (8|10)\b|8:30 PM|12:30|20:30/);
  });
});
