import { createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ISSUED_QUESTIONNAIRE } from "@/lib/intake/questionnaire";

const h = vi.hoisted(() => ({ history: [] as Array<Record<string, unknown>> }));
vi.mock("next/navigation", () => ({
  notFound: () => { throw new Error("notFound"); },
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
}));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({ studio: { id: "studio-1" } }),
  getPractitionersForStudio: async () => [],
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    const q: Record<string, unknown> = {};
    q.select = () => q;
    q.eq = () => q;
    q.maybeSingle = async () => ({ data: { id: "client-1", name: "Synthetic Client", email: null }, error: null });
    return { from: () => q };
  },
}));
vi.mock("@/lib/intake/queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/intake/queries")>()),
  getIntakeHistoryForClient: async () => h.history,
  getIntakeById: async () => null,
}));
vi.mock("@/lib/consent/queries", () => ({ getPortalPhotoConsentsForPractitionerView: async () => [] }));
vi.mock("@/app/(app)/clients/[id]/intake/actions", () => ({
  markIntakeReviewedAction: vi.fn(), saveIntakeNotesAction: vi.fn(),
}));
vi.mock("@/components/pending-link", () => ({
  PendingLink: ({ href, children }: { href: string; children: ReactNode }) => createElement("a", { href }, children),
}));
const Stub = () => null;
vi.mock("@/components/signed-consent-viewer", () => ({ SignedConsentViewer: Stub }));
vi.mock("@/components/intake-consent-record-viewer", () => ({ IntakeConsentRecordViewer: Stub }));
vi.mock("@/app/(app)/clients/[id]/intake/IntakeReissueCard", () => ({ IntakeReissueCard: Stub }));
vi.mock("@/app/(app)/clients/[id]/intake/IntakeResendCard", () => ({ IntakeResendCard: Stub }));
vi.mock("@/app/(app)/clients/[id]/intake/IntakeHistoryList", () => ({ IntakeHistoryList: Stub }));

const { default: ClientIntakePage } = await import("@/app/(app)/clients/[id]/intake/page");

function row(id: string, submittedAt: string | null, status: string, responses: Record<string, unknown>, snapshot: unknown = ISSUED_QUESTIONNAIRE) {
  return {
    id, studio_id: "studio-1", client_id: "client-1", status, submitted_at: submittedAt,
    started_at: "2026-01-01T10:00:00Z", reviewed_at: status === "reviewed" ? submittedAt : null, reviewed_by: null,
    practitioner_notes: null, requested_at: null, requested_by: null, responses, questionnaire_snapshot: snapshot,
  };
}
async function render(intake?: string) {
  return renderToStaticMarkup(await ClientIntakePage({
    params: Promise.resolve({ id: "client-1" }),
    searchParams: Promise.resolve({ intake }),
  }));
}

const OLD = row("old", "2026-01-02T10:00:00Z", "reviewed", { medical_conditions: ["pcos"] });
const NEW = row("new", "2026-12-02T10:00:00Z", "submitted", { medical_conditions: ["pcos", "pregnancy"] });

beforeEach(() => { h.history = [NEW, OLD]; });

describe("intake change review on the client's intake page", () => {
  it("shows the changed answer before and now, with its review wording", async () => {
    const html = await render();
    const change = html.slice(html.indexOf('data-testid="intake-change-medical_conditions"'), html.indexOf("Consent answers are not compared here"));
    expect(change).toContain("Polycystic ovarian syndrome (PCOS / PMOD), ");
    expect(change).toContain("Pregnancy or breastfeeding");
    expect(change).toContain("Review before continuous/galvanic current");
    expect(html).toContain("Needs review");
    expect(html).toContain("/clients/client-1/intake?intake=old");
  });

  it("names the changes beside the Mark reviewed step", async () => {
    const html = await render();
    const form = html.slice(html.indexOf('id="intake-review"'));
    expect(form).toContain("1 answer changed since the intake reviewed before this one.");
    expect(form).toContain('data-testid="intake-mark-reviewed"');
  });

  it("keeps the changes readable after the review, without a second review control", async () => {
    h.history = [{ ...NEW, status: "reviewed", reviewed_at: "2026-12-03T10:00:00Z" }, OLD];
    const html = await render();
    expect(html).toContain('data-testid="intake-change-medical_conditions"');
    expect(html).not.toContain('data-testid="intake-mark-reviewed"');
    expect(html).not.toContain("Go to Mark reviewed");
  });

  it("compares with the last reviewed intake, so changes in an unreviewed one in between are not lost", async () => {
    const seen = row("seen", "2026-01-02T10:00:00Z", "reviewed", { medical_conditions: ["__none__"] });
    const skipped = row("skipped", "2026-06-02T10:00:00Z", "submitted", { medical_conditions: ["pregnancy", "pacemaker"] });
    const latest = row("latest", "2026-12-02T10:00:00Z", "submitted", { medical_conditions: ["pregnancy", "pacemaker"] });
    h.history = [latest, skipped, seen];
    const html = await render();
    const said = "1 answer changed since the intake reviewed before this one. 1 intake in between was not reviewed first.";
    expect(html.split(said)).toHaveLength(4);
    expect(html).not.toContain("No answers changed");
    expect(html).toContain('data-testid="intake-change-medical_conditions"');
    expect(html).toContain("/clients/client-1/intake?intake=seen");
    expect(html).toContain("/clients/client-1/intake?intake=skipped");
  });

  it("says everywhere, not only in the panel, that the previous intake was not reviewed", async () => {
    h.history = [{ ...NEW, responses: OLD.responses }, { ...OLD, status: "submitted", reviewed_at: null }];
    const html = await render();
    const said = "No answers changed since the previous intake, but that intake was not reviewed first. Read every answer.";
    expect(html.split(said)).toHaveLength(4);
  });

  it("does not present a first intake as unchanged", async () => {
    h.history = [NEW];
    const html = await render();
    expect(html).toContain("There is no earlier submitted intake to compare with.");
    expect(html).not.toContain('data-testid="intake-changes"');
    expect(html).not.toContain("No answers changed");
  });

  it("does not compare a draft", async () => {
    h.history = [row("draft", null, "in_progress", { medical_conditions: ["pregnancy"] }), OLD];
    const html = await render();
    expect(html).not.toContain('data-testid="intake-changes"');
    expect(html).not.toContain("earlier submitted intake");
  });

  it("asks for a full read when the previous questionnaire cannot be verified", async () => {
    h.history = [NEW, { ...OLD, questionnaire_snapshot: { forged: true } }];
    const html = await render();
    expect(html).toContain("Hone could not compare this intake with the intake reviewed before this one. Read every answer.");
    expect(html).toContain("Go to Mark reviewed");
    expect(html).not.toContain("No answers changed");
  });

  it("does not send the reader to a switched-off review step when this intake cannot be verified", async () => {
    h.history = [{ ...NEW, questionnaire_snapshot: { forged: true } }, OLD];
    const html = await render();
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*data-testid="intake-mark-reviewed"/);
    expect(html).toContain("so it cannot be compared");
    expect(html).toContain("It cannot be marked reviewed in Hone.");
    expect(html).not.toContain("Go to Mark reviewed");
    expect(html).not.toContain("See what changed");
    expect(html).not.toContain("Read every answer");
    expect(html).not.toContain("No answers changed");
  });
});
