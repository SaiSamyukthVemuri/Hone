import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/components/pending-link", () => ({
  PendingLink: ({ children, ...rest }: Record<string, unknown> & { children: unknown }) =>
    createElement("a", { href: rest.href, className: rest.className }, children as never),
}));
vi.mock("@/app/(app)/clients/[id]/intake/IntakeResendCard", () => ({
  IntakeResendCard: () => createElement("div", { "data-testid": "intake-resend-card" }),
}));
vi.mock("@/app/(app)/clients/[id]/intake/StartAssistedIntakeButton", () => ({
  StartAssistedIntakeButton: () => createElement("button", { "data-testid": "start-assisted-intake" }, "Start assisted intake"),
}));
vi.mock("@/components/signed-consent-viewer", () => ({ SignedConsentViewer: () => null }));

const { HealthTab } = await import("@/app/(app)/clients/[id]/_profile/tabs/HealthTab");
type Props = Parameters<typeof HealthTab>[0];

const intake = (status: "in_progress" | "submitted" | "reviewed") =>
  ({
    id: "i1",
    status,
    started_at: "2026-11-01T15:00:00Z",
    submitted_at: status === "in_progress" ? null : "2026-11-09T15:00:00Z",
    reviewed_at: status === "reviewed" ? "2026-11-10T15:00:00Z" : null,
    intake_link_last_sent_at: null,
    intake_link_expires_at: null,
  }) as never;

const note = (body: string, at: string) => ({ latest: { body, occurred_at: at, author_name: "Synthetic", areas: [] } as never, total: 1 });

const base: Props = {
  clientId: "c1",
  clientName: "Alma",
  clientHasEmail: true,
  timeZone: "America/Toronto",
  intake: intake("reviewed"),
  submittedIntake: { id: "i1", status: "reviewed", submitted_at: "2026-11-09T15:00:00Z", reviewed_at: "2026-11-10T15:00:00Z" },
  cautions: null,
  fitzpatrickConfirmed: "Not set",
  fitzpatrickSelfReported: "Not completed",
  clinicalNotes: {
    consultation: note("Compared the current area with the prior visit.", "2026-11-09T15:00:00Z"),
    skin_hair_analysis: { latest: null, total: 0 },
  },
  consentTemplates: [],
  latestSignatures: [],
  consentUnavailable: false,
  nowMs: Date.parse("2026-12-12T15:00:00Z"),
};
const html = (over: Partial<Props> = {}) => renderToStaticMarkup(createElement(HealthTab, { ...base, ...over }));
const section = (out: string, id: string) => out.split(`data-testid="${id}"`)[1]!.split("</section>")[0]!;

describe("the Health & Forms tab matches the reference layout", () => {
  it("has the tab heading with a primary View intake", () => {
    const top = section(html(), "profile-tab-top");
    expect(top).toContain(">Health &amp; Forms</h2>");
    expect(top).toContain("Keep clinical cautions, intake and consent easy to find.");
    expect(top).toMatch(/href="\/clients\/c1\/intake"[^>]*>View intake</);
  });

  it("puts intake, consent and history in the main column; cautions, skin & hair and consultation in the aside, in order", () => {
    const out = html();
    const [main, aside] = out.split('data-testid="profile-tab-split"')[1]!.split("<aside");
    const order = (s: string, ids: string[]) => ids.map((id) => s.indexOf(`data-testid="${id}"`));
    const m = order(main!, ["health-intake-panel", "consent-forms-panel", "health-intake-history"]);
    expect(m.every((i) => i > -1)).toBe(true);
    expect([...m].sort((a, b) => a - b)).toEqual(m);
    const a = order(aside!, ["health-clinical-cautions", "health-skin-hair", "health-consultation"]);
    expect(a.every((i) => i > -1)).toBe(true);
    expect([...a].sort((x, y) => x - y)).toEqual(a);
  });

  it("shows the intake state with a compact date and status tag", () => {
    const panel = section(html(), "health-intake-panel");
    expect(panel).toContain("Intake on file");
    expect(panel).toContain("Reviewed Nov 10, 2026");
    expect(panel).toContain(">Reviewed</span>");
    expect(section(html({ intake: intake("submitted") }), "health-intake-panel")).toContain("Awaiting review");
  });

  it("offers exactly one View intake link, so a tap target is never ambiguous", () => {
    for (const status of ["in_progress", "submitted", "reviewed"] as const) {
      expect(html({ intake: intake(status) }).match(/>View intake</g) ?? []).toHaveLength(1);
    }
  });

  it("offers assisted intake when none exists, and the resend card while one is in progress", () => {
    const none = section(html({ intake: null }), "health-intake-panel");
    expect(none).toContain("No intake submitted");
    expect(none).toContain('data-testid="start-assisted-intake"');
    expect(section(html({ intake: null }), "profile-tab-top")).not.toContain("View intake");
    const progress = section(html({ intake: intake("in_progress") }), "health-intake-panel");
    expect(progress).toContain("Intake started Nov 1, 2026, not yet submitted.");
    expect(progress).toContain('data-testid="intake-resend-card"');
  });

  it("lists the latest submission in intake history", () => {
    const hist = section(html(), "health-intake-history");
    expect(hist).toContain("Nov 10, 2026");
    expect(hist).toContain("Health intake · reviewed");
    expect(section(html({ submittedIntake: null }), "health-intake-history")).toContain("No previous submissions.");
  });

  it("shows the consent notice when no form is configured", () => {
    expect(section(html(), "consent-forms-panel")).toContain("No active consent forms configured for this studio.");
  });

  it("distinguishes current, updated, unsigned and paused treatment consent for staff", () => {
    const template = { id: "t1", title: "Treatment consent", form_type: "treatment_consent", version: 2, is_live: true };
    const signature: Props["latestSignatures"][number] = {
      id: "s1", template_id: "t1", template_title_snapshot: "Treatment consent",
      template_body_snapshot: "Signed version one", template_version: 1,
      signature_name: "Alma Test", signed_at: "2026-11-09T15:00:00Z",
      created_at: "2026-11-09T15:00:00Z", response: "accepted",
      response_label_snapshot: null, template_hash: "synthetic-hash",
    };
    const renderConsent = (consentTemplates: Props["consentTemplates"], latestSignatures: Props["latestSignatures"] = []) =>
      section(html({ consentTemplates, latestSignatures }), "consent-forms-panel");
    const outdated = renderConsent([template], [signature]);
    expect(outdated).toContain("Updated consent required");
    expect(outdated).toContain("re-sign needed (current v2)");
    expect(outdated).toContain("Alma Test");
    expect(renderConsent([template], [{ ...signature, template_version: 2 }])).toContain("Signed current version");
    expect(renderConsent([template])).toContain("Awaiting signature");
    const paused = renderConsent([{ ...template, is_live: false }], [signature]);
    expect(paused).toContain("Not requested in the portal");
    expect(paused).toContain("Alma Test");
    expect(paused).not.toMatch(/Updated consent required|re-sign needed|need attention/);
  });

  it("shows clinical cautions in a red box, or says absence is not clearance", () => {
    expect(section(html({ cautions: "Synthetic caution text" }), "health-clinical-cautions")).toMatch(/bg-rose-50[^>]*>Synthetic caution text</);
    expect(section(html(), "health-clinical-cautions")).toContain("Absence of a note is not clinical clearance.");
  });

  it("shows Fitzpatrick values and the latest consultation with a link to Notes", () => {
    const skin = section(html(), "health-skin-hair");
    expect(skin).toContain("Fitzpatrick · confirmed");
    expect(skin).toContain("Not set");
    expect(skin).toContain("Not completed");
    const cons = section(html(), "health-consultation");
    expect(cons).toContain("Compared the current area with the prior visit.");
    expect(cons).toContain("Nov 9, 2026");
    expect(cons).toMatch(/href="\/clients\/c1\?tab=notes"[^>]*>View notes</);
  });
});

describe("Health reads what it renders, and never private warnings", () => {
  const page = readFileSync("app/(app)/clients/[id]/page.tsx", "utf8");
  const tab = readFileSync("app/(app)/clients/[id]/_profile/tabs/HealthTab.tsx", "utf8");
  it("widens the clinical-notes and submitted-intake reads to Health", () => {
    expect(page).toContain('if (isOverview || activeTab === "health") {\n        clinicalNotesSummary = await getClinicalNotesSummary(client.id);');
    expect(page).toMatch(/isOverview \|\| activeTab === "notes" \|\| activeTab === "health"\s*\? getLatestSubmittedOrReviewedIntakeForClient/);
  });
  it("cautions come from the clinical caution field, never private warnings", () => {
    expect(page).toMatch(/<HealthTab[\s\S]*?cautions=\{client\.allergies\}/);
    expect(tab).not.toMatch(/private_warnings|privateWarnings/);
  });
});

describe("intake history opens the submission it shows", () => {
  it("links View to the displayed submitted intake, not the newer in-progress one", () => {
    const out = section(html({
      intake: intake("in_progress"),
      submittedIntake: { id: "older-submitted", status: "submitted", submitted_at: "2026-10-01T15:00:00Z", reviewed_at: null },
    }), "health-intake-history");
    expect(out).toMatch(/href="\/clients\/c1\/intake\?intake=older-submitted"[^>]*>View</);
  });
});
