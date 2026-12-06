import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../..");
const read = (p: string) => readFileSync(path.join(ROOT, p), "utf8");

function formBody(src: string, action: string): string[] {
  const out: string[] = [];
  const re = new RegExp(`<form[^>]*\\baction=\\{${action}\\}`, "g");
  for (const m of src.matchAll(re)) out.push(src.slice(m.index!, src.indexOf("</form>", m.index!)));
  const usedViaWrapper = new RegExp(`<RemoveRowForm\\s+action=\\{${action}\\}`).test(src);
  if (usedViaWrapper) {
    const fn = src.indexOf("function RemoveRowForm(");
    const start = src.indexOf("<form", fn);
    if (fn > -1 && start > -1) out.push(src.slice(start, src.indexOf("</form>", start)));
  }
  return out;
}

const CASES: Array<[file: string, actions: string[]]> = [
  ["app/(app)/clients/[id]/page.tsx", ["deleteClientPricingAction"]],
  ["app/(app)/settings/availability/AvailabilityClient.tsx", ["deleteOverrideAction", "deleteBlockoutAction"]],
  ["app/(app)/settings/waitlist/page.tsx", ["removeWaitlistEntryAction"]],
  ["app/(app)/settings/waitlist/replies/page.tsx", ["acknowledgeReplyAction"]],
  ["components/waitlist/decline-follow-up-section.tsx", ["eraseAnswersAction", "markHandledAction", "keepWithdrawalAction", "linkAppointmentAction"]],
];

describe("mutation forms submit through PendingButton", () => {
  for (const [file, actions] of CASES) {
    for (const action of actions) {
      it(`${file}: ${action}`, () => {
        const bodies = formBody(read(file), action);
        expect(bodies.length).toBeGreaterThan(0);
        for (const b of bodies) {
          expect(b).toContain("<PendingButton");
          expect(b).not.toMatch(/<button\b[^>]*type="submit"/);
        }
      });
    }
  }
  it("availability: the override and blockout removals reach the page only through RemoveRowForm, never a bare <form action>", () => {
    const src = read("app/(app)/settings/availability/AvailabilityClient.tsx");
    for (const action of ["deleteOverrideAction", "deleteBlockoutAction"]) {
      expect(src, `${action} is passed to RemoveRowForm`).toMatch(new RegExp(`<RemoveRowForm\\s+action=\\{${action}\\}`));
      expect(src, `no bare <form action={${action}}> is left`).not.toMatch(new RegExp(`<form[^>]*\\baction=\\{${action}\\}`));
    }
    const fn = src.indexOf("function RemoveRowForm(");
    const start = src.indexOf("<form", fn);
    const body = src.slice(start, src.indexOf("</form>", start));
    expect(fn).toBeGreaterThan(-1);
    expect(body).toContain("<PendingButton");
    expect(body).not.toMatch(/<button\b/);
  });
  it("the waitlist row actions (a form per action) use PendingButton too", () => {
    const src = read("app/(app)/settings/waitlist/page.tsx");
    const i = src.indexOf("<form key={action} action={formAction}>");
    expect(i).toBeGreaterThan(-1);
    const body = src.slice(i, src.indexOf("</form>", i));
    expect(body).toContain("<PendingButton");
    expect(body).toContain("data-testid={`waitlist-action-${action}`}");
    expect(body).not.toMatch(/<button\b/);
  });
});
