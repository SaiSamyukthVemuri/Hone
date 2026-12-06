import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const REPO = path.resolve(__dirname, "../../..");
const read = (rel: string) => readFileSync(path.join(REPO, rel), "utf8");
const codeOnly = (src: string) =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/^\s*\/\/.*$/gm, "");

const PAGE = read("app/(app)/dashboard/page.tsx");
const PAGE_CODE = codeOnly(PAGE);

const ROW = PAGE_CODE.slice(
  PAGE_CODE.indexOf("function AppointmentRow("),
  PAGE_CODE.indexOf("function AppointmentStatusPill("),
);
const PAGE_BODY = PAGE_CODE.slice(
  PAGE_CODE.indexOf("export default async function DashboardPage("),
  PAGE_CODE.indexOf("function AppointmentRow("),
);

vi.mock("@/app/(app)/clients/[id]/portal-link-actions", () => ({
  sendPortalLinkAction: vi.fn(async () => ({ ok: true })),
}));

const { createElement } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { CardOnFilePill, CurrentPill } = await import(
  "@/app/(app)/dashboard/today-status-pills"
);
const { TodayPortalLinkButton, PortalSendStatus, hintFromResult } = await import(
  "@/app/(app)/dashboard/TodayPortalLinkButton"
);

describe("A — Current", () => {
  it("the pill renders the word the practitioner scans for", () => {
    const html = renderToStaticMarkup(createElement(CurrentPill));
    expect(html).toContain("Current");
    expect(html).toContain('data-testid="today-current-pill"');
    expect(html).not.toMatch(/\bbg-red-|\bbg-rose-/);
  });

  it("the row highlight is driven by the page-level `isCurrent` decision, not a row clock", () => {
    expect(ROW).toMatch(/isCurrent: boolean;/);
    expect(ROW).toMatch(/\{isCurrent && <CurrentPill \/>\}/);
    expect(ROW).toMatch(/data-testid=\{isCurrent \? "today-current-row" : undefined\}/);
    expect(ROW).toMatch(/isCurrent[\s\S]{0,200}border-l-4[\s\S]{0,200}dark:bg-blue-950/);
  });

  it("NOW is read ONCE per render and shared by every row", () => {
    expect(PAGE_BODY).toMatch(/const renderNow = new Date\(\);/);
    expect((PAGE_BODY.match(/new Date\(\)/g) ?? []).length).toBe(1);
    expect(ROW).not.toMatch(/new Date\(\)/);
    expect(PAGE_CODE).not.toMatch(/Date\.now\(\)/);
    expect(PAGE_CODE).not.toMatch(/setInterval|setTimeout|useEffect/);
  });

  it("the page asks the shared predicate, and gets a SET (overlaps survive)", () => {
    expect(PAGE_CODE).toMatch(
      /import \{ currentAppointmentIds \} from "@\/lib\/dashboard\/current-appointment"/,
    );
    expect(PAGE_BODY).toMatch(
      /currentAppointmentIds\(\s*visibleAppointments,\s*renderNow\.getTime\(\),?\s*\)/,
    );
    expect(PAGE_BODY).toMatch(
      /isCurrent=\{currentAppointmentIdSet\.has\(appt\.id\)\}/,
    );
  });
});

describe("B — Consultation notes", () => {
  it("the row links to the Treatment tab, where the consultation writer lives since #1300", () => {
    expect(ROW).toMatch(/href: `\/clients\/\$\{appt\.client_id\}\?tab=treatment`/);
    expect(read("app/(app)/dashboard/visit-actions.tsx")).toMatch(/data-testid="today-consultation-notes"/);
    expect(ROW).not.toMatch(/\/consultation\/new|\/notes\/new/);
  });

  it("the label upgrade is derived from the ALREADY-LOADED service modality", () => {
    expect(ROW).toMatch(
      /const isConsultationVisit = appt\.service\?\.modality === "consultation";/,
    );
    expect(ROW).toMatch(
      /isConsultationVisit\s*\?\s*\n?\s*"Start consultation notes"\s*\n?\s*:\s*"Consultation notes"/,
    );
  });

  it("the Dashboard did NOT become a second clinical-note writer", () => {
    expect(PAGE_CODE).not.toMatch(/clinical-note|clinicalNote|ClinicalNote/i);
    expect(PAGE_CODE).not.toMatch(/client_clinical_notes/);
    expect(PAGE_CODE).not.toMatch(/<textarea|<dialog|role="dialog"/);
    expect(PAGE_CODE).not.toMatch(/"use server"/);
    const ACTIONS = read("app/(app)/dashboard/visit-actions.tsx");
    expect(ACTIONS).toMatch(/<PendingLink\b[\s\S]{0,400}today-consultation-notes/);
    expect(ACTIONS).not.toMatch(
      /<(button|form)[\s\S]{0,400}today-consultation-notes/,
    );
  });
});

describe("C — Card status", () => {
  const html = (status: "card_on_file" | "no_card" | "unavailable") =>
    renderToStaticMarkup(createElement(CardOnFilePill, { status }));

  it("an active card says Card on file, in calm green", () => {
    const out = html("card_on_file");
    expect(out).toContain("Card on file");
    expect(out).toMatch(/emerald/);
    expect(out).not.toMatch(/No card/);
  });

  it("a trusted absence says No card, in visible amber", () => {
    const out = html("no_card");
    expect(out).toContain("No card");
    expect(out).toMatch(/amber/);
  });

  it("A FAILED READ SAYS 'Card status unavailable' AND NEVER 'No card'", () => {
    const out = html("unavailable");
    expect(out).toContain("Card status unavailable");
    expect(out).not.toMatch(/No card/);
    expect(out).not.toMatch(/Card on file/);
    expect(out).not.toMatch(/amber/);
    expect(out).toMatch(/neutral/);
  });

  it("the three states are distinguishable to a test and to a reader", () => {
    for (const s of ["card_on_file", "no_card", "unavailable"] as const) {
      expect(html(s)).toContain(`data-card-status="${s}"`);
    }
  });

  it("the page resolves status per client from ONE batch load", () => {
    expect(PAGE_CODE).toMatch(
      /loadCardOnFileForStudio,\s*\n?\s*resolveCardOnFileStatus,/,
    );
    expect((PAGE_BODY.match(/loadCardOnFileForStudio\(/g) ?? []).length).toBe(1);
    expect(PAGE_BODY).toMatch(
      /loadCardOnFileForStudio\(studio\.id, selectedDayClientIds\)/,
    );
    expect(ROW).not.toMatch(/loadCardOnFileForStudio|getCardOnFileStatuses|createClient|from\("/);
    expect(PAGE_BODY).toMatch(
      /cardOnFile=\{resolveCardOnFileStatus\(\s*cardOnFileLoad,\s*appt\.client_id,?\s*\)\}/,
    );
  });

  it("card status is a DIFFERENT fact from the appointment's payment state", () => {
    expect(ROW).toMatch(/paymentState: AppointmentPaymentState;/);
    expect(ROW).toMatch(/cardOnFile: CardOnFileStatus \| null;/);
    expect(ROW).not.toMatch(/cardOnFile\s*=\s*paymentState|paymentState\s*===\s*"[a-z_]+"\s*\?\s*"(card_on_file|no_card)"/);
  });
});

describe("D — Send portal link", () => {
  it("is offered ONLY for a trusted no_card row", () => {
    expect(ROW).toMatch(
      /const offerPortalLink = shouldOfferPortalLink\(cardOnFile\);/,
    );
    expect(ROW).toMatch(/\{offerPortalLink && \(\s*\n?\s*<TodayPortalLinkButton/);
    expect(ROW).not.toMatch(/cardOnFile !== "card_on_file"/);
  });

  it("reuses the existing practitioner action — no second magic-link path", () => {
    const BTN = read("app/(app)/dashboard/TodayPortalLinkButton.tsx");
    expect(BTN).toMatch(
      /import \{[\s\S]{0,120}sendPortalLinkAction[\s\S]{0,120}\} from "@\/app\/\(app\)\/clients\/\[id\]\/portal-link-actions"/,
    );
    expect(codeOnly(BTN)).not.toMatch(
      /issuePortalMagicLink|resend|sendEmail|createAdminClient|token/i,
    );
    expect(PAGE_CODE).not.toMatch(/issuePortalMagicLink|portal_magic_link/);
  });

  it("says what the email IS — a portal link, not a card reminder", () => {
    const out = renderToStaticMarkup(
      createElement(TodayPortalLinkButton, {
        clientId: "c1",
        clientHasEmail: true,
      }),
    );
    expect(out).toContain("Send portal link");
    expect(out).not.toMatch(/card reminder|Remind about card/i);
    expect(out).toContain('data-testid="today-send-portal-link"');
    expect(out).not.toMatch(/<button[^>]*\sdisabled=/);
    expect(out).toMatch(/min-h-\[44px\]/);
  });

  it("with NO email on file the send is disabled and says why", () => {
    const out = renderToStaticMarkup(
      createElement(TodayPortalLinkButton, {
        clientId: "c1",
        clientHasEmail: false,
      }),
    );
    expect(out).toMatch(/<button[^>]*\sdisabled=/);
    expect(out).toContain("No email on file");
  });

  it("a SUCCESSFUL send says 'Portal link sent.'", () => {
    const out = renderToStaticMarkup(
      createElement(PortalSendStatus, { hint: hintFromResult({ ok: true }) }),
    );
    expect(out).toContain("Portal link sent.");
    expect(out).toContain('data-testid="today-portal-link-sent"');
  });

  it("a rate-limited / failed send shows the action's OWN safe copy, unchanged", () => {
    const safe =
      "Too many portal links sent to this client recently. Please try again later.";
    const out = renderToStaticMarkup(
      createElement(PortalSendStatus, {
        hint: hintFromResult({ ok: false, error: safe }),
      }),
    );
    expect(out).toContain(safe);
    expect(out).not.toMatch(/portal\/verify|token|http/i);
  });

  it("the button routes BOTH outcomes through that one mapping", () => {
    const BTN = codeOnly(read("app/(app)/dashboard/TodayPortalLinkButton.tsx"));
    expect(BTN).toMatch(
      /setHint\(hintFromResult\(await sendPortalLinkAction\(fd\)\)\)/,
    );
    expect(BTN).toMatch(/<PortalSendStatus hint=\{hint\} \/>/);
    expect(BTN).toMatch(/pending \? "Sending…" : "Send portal link"/);
  });

  it("the email flag comes from the row's EXISTING client projection", () => {
    expect(PAGE_BODY).toMatch(/client:clients\(id, name, \$\{preferredNameColumn\(includePreferred\)\}allergies, pronouns, email\)/);
    expect(ROW).toMatch(/clientHasEmail=\{!!appt\.client\?\.email\?\.trim\(\)\}/);
  });
});

describe("row hygiene", () => {
  it("no interactive control is nested inside the row-body link", () => {
    const opening = /<(\w*Link)\n\s+href=\{`\/calendar\//.exec(ROW);
    expect(opening, "the row-body calendar link must exist").not.toBeNull();
    const linkStart = opening!.index;
    const linkEnd = ROW.indexOf(`</${opening![1]}>`, linkStart);
    const body = ROW.slice(linkStart, linkEnd);
    expect(linkEnd).toBeGreaterThan(linkStart);
    expect(body).not.toMatch(/<button|TodayPortalLinkButton|onClick/);
    expect(ROW).toMatch(/<CardOnFilePill status=\{cardOnFile\} \/>/);
    expect(ROW).toMatch(/<CurrentPill \/>/);
  });

  it("the secondary actions wrap instead of forming a wall of buttons", () => {
    expect(ROW).toMatch(/flex flex-wrap items-center justify-start gap-x-3 gap-y-1/);
    expect(ROW).toMatch(/data-testid="today-row-details"/);
  });
});

describe("RC1 — portal send: all three settlement paths", () => {
  const SRC = read("app/(app)/dashboard/TodayPortalLinkButton.tsx");

  it("the transition body is wrapped, so a rejection cannot escape it", () => {
    const body = codeOnly(SRC);
    expect(
      body,
      "the awaited action must sit inside a try/catch",
    ).toMatch(/startTransition\(async \(\) => \{[\s\S]{0,200}try \{[\s\S]{0,200}await sendPortalLinkAction/);
    expect(body).toMatch(/\}\s*catch\s*\{/);
  });

  it("RESOLVED SUCCESS still reports the unchanged success copy", () => {
    expect(hintFromResult({ ok: true })).toEqual({ kind: "sent" });
  });

  it("RESOLVED REFUSAL still passes the action's OWN safe copy through unchanged", () => {
    expect(
      hintFromResult({ ok: false, error: "Too many portal links sent to this client recently." }),
    ).toEqual({
      kind: "error",
      message: "Too many portal links sent to this client recently.",
    });
  });

  it("a REJECTION renders calm generic copy and NEVER the thrown text", () => {
    const body = codeOnly(SRC);
    const generic = "Could not send portal link. Please try again.";
    expect(body, "the catch must render fixed copy").toContain(generic);
    expect(body).not.toMatch(/catch\s*\(\s*\w+\s*\)[\s\S]{0,200}message:\s*\w+(\.message)?\s*[,}]/);
    expect(body).not.toMatch(/String\(\s*err/);
  });

  it("the catch does not swallow the refusal path into the generic copy", () => {
    const hint = hintFromResult({ ok: false, error: "Client not found in your studio." });
    expect(hint.kind).toBe("error");
    expect(hint.kind === "error" && hint.message).toBe(
      "Client not found in your studio.",
    );
  });
});
