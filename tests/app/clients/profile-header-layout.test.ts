import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const PAGE = readFileSync("app/(app)/clients/[id]/page.tsx", "utf8");
const HEADER = PAGE.slice(PAGE.indexOf('<section data-testid="client-profile-header">'), PAGE.indexOf("<ProfileTabBar"));
describe("profile header (HON-69 phase 1)", () => {
  it("identifies the client by initials only: no image element and no photo source", () => {
    expect(HEADER).toMatch(/data-testid="client-profile-avatar"[\s\S]{0,400}\{clientAvatarInitials\(clientDisplay\)\}/);
    expect(HEADER).not.toMatch(/<img\b|<Image\b|portrait|signedUrl|images\//i);
  });
  it("actions in reference order: Log session, Book appointment, owner-only View statement, Edit client", () => {
    const order = ["+ Log session", "<BookAppointment", "View statement", 'aria-label="Edit client"'].map((m) => HEADER.indexOf(m));
    for (let i = 0; i < order.length; i++) expect(order[i], String(i)).toBeGreaterThan(i === 0 ? -1 : order[i - 1]!);
    expect(HEADER.slice(HEADER.indexOf("<BookAppointment"), HEADER.indexOf("View statement"))).toMatch(/\{isOwner && \(/);
  });
  it("call and email sit directly under the client's name", () => {
    expect(HEADER).toMatch(/<\/h1>[\s\S]{0,200}<\/div>\s*<ContactLinks phone=\{client\.phone\} email=\{client\.email\} \/>\s*<p data-testid="client-profile-subline"/);
  });
  it("the edit link says Edit beside its pencil", () => {
    expect(HEADER).toMatch(/aria-label="Edit client"[\s\S]{0,200}?<PencilIcon \/>\s*Edit<\/span>\s*<\/PendingLink>/);
  });
  it("links to the existing archive or restore controls without submitting a change", () => {
    const editor = readFileSync("app/(app)/clients/[id]/edit/page.tsx", "utf8");
    expect(HEADER).toContain('href={`/clients/${client.id}/edit#client-archive`}');
    expect(HEADER).toContain('client.archived_at ? "Unarchive client" : "Archive client"');
    expect(editor).toMatch(/<section id="client-archive"[\s\S]*?<UnarchiveClientForm[\s\S]*?<ArchiveClientControl/);
  });
  it("the subline says Client profile, or Archived client, after any pronouns", () => {
    expect(HEADER).toMatch(/\{client\.pronouns && <span>\{client\.pronouns\} · <\/span>\}/);
    expect(HEADER).toMatch(/client\.archived_at \? "Archived client" : "Client profile"/);
  });
});
describe("overview shape", () => {
  const OVERVIEW = PAGE.slice(PAGE.indexOf('{activeTab === "overview" && ('), PAGE.indexOf('{activeTab === "messages"'));
  it("stats above the tabs; Overview: pinned notes beside Remember for today, then the main column and the supporting column", () => {
    expect(PAGE.indexOf("<VisitSummary")).toBeLessThan(PAGE.indexOf("<ProfileTabBar"));
    expect(OVERVIEW).not.toContain("<VisitSummary");
    const marks = ['data-testid="profile-overview-grid"', 'data-testid="profile-memory-row"', "{pinnedNotesCard}", "<RememberToday", "<ClinicalCautionBox", "<LastVisitCard", "<TreatmentIntelligenceCard", '<aside aria-label="Supporting client information"', "<NeedsAttention", "<ClientInformationPanel", "<HealthFormsSummary", "<ClinicalNotesSummary"];
    const at = marks.map((m) => OVERVIEW.indexOf(m));
    expect(at[0], marks[0]).toBeGreaterThan(-1);
    for (let i = 1; i < at.length; i++) expect(at[i], marks[i]).toBeGreaterThan(at[i - 1]!);
  });
  it("the clinical caution is read before the treatment cards on phones and tablets, and tops the supporting column on wide screens", () => {
    expect(OVERVIEW.match(/<ClinicalCautionBox/g)).toHaveLength(1);
    expect(OVERVIEW).toMatch(/\{client\.allergies && \(\s*<div className="min-w-0 lg:col-start-2">\s*<ClinicalCautionBox text=\{client\.allergies\} \/>/);
    expect(OVERVIEW).toMatch(/client\.allergies && "lg:col-start-1 lg:row-span-2 lg:row-start-2"\)\}>\s*<LastVisitCard/);
  });
  it("private warnings never reach the overview or the header", () => {
    expect(OVERVIEW).not.toMatch(/private_warnings|personalNotes/);
    expect(HEADER).not.toMatch(/private_warnings|personalNotes/);
  });
});
