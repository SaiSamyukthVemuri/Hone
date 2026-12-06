import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import {
  AdmissionActions,
  AdmissionRow,
  waitingLabel,
  type AdmissionEntry,
} from "@/components/waitlist/admission-row";
import { WAITLIST_ENTRY_STATUSES } from "@/lib/waitlist/admission-model";
import {
  PRACTITIONER_ACTIONS,
  entryActionSurface,
} from "@/lib/waitlist/b4-invitation-draft";
import type { AdapterCapabilities } from "@/lib/waitlist/invite-to-book-contract";
const ENTRY: AdmissionEntry = {
  id: "entry-1",
  name: "Sarah Jones",
  email: "sarah@example.test",
  availabilityLabel: "Weekday availability",
  waitingDays: 41,
  status: "waiting",
};
const CONNECTED: AdapterCapabilities = {
  enforcesScope: true,
  canResend: true,
  canCancel: true,
  canReturnToWaitlist: true,
  canRemove: true,
};
const LIVE = { invitationElapsed: false, invitationRedeemed: false };
const ELAPSED = { invitationElapsed: true, invitationRedeemed: false };
const DISABLED = 'disabled=""';
const row = (entry: Partial<AdmissionEntry> = {}, capabilities?: AdapterCapabilities | null) =>
  renderToStaticMarkup(AdmissionRow({ entry: { ...ENTRY, ...entry }, capabilities }));
const invited = (invitation: AdmissionEntry["invitation"], capabilities?: AdapterCapabilities | null) =>
  row({ status: "invited", invitation }, capabilities);
const idsOf = (html: string) => [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
const describedBy = (html: string) =>
  [...html.matchAll(/aria-describedby="([^"]+)"/g)].flatMap((m) => m[1].split(/\s+/).filter(Boolean));
function controlTag(html: string, action: string): string {
  const tag = [...html.matchAll(/<(?:button|summary)[^>]*>/g)]
    .map((m) => m[0])
    .find((t) => t.includes(`data-testid="admission-action-${action}"`));
  if (!tag) throw new Error(`no control rendered for action "${action}"`);
  return tag;
}
function hasControl(html: string, action: string): boolean {
  return html.includes(`data-testid="admission-action-${action}"`);
}
describe("the waiting row a practitioner reads", () => {
  const html = row();
  it("shows name, availability and an honest wait, and offers exactly one full-width action", () => {
    expect(html).toContain("Sarah Jones");
    expect(html).toContain("Weekday availability");
    expect(html).toContain("Waiting 41 days");
    expect(html).toContain("Invite to book");
    for (const forbidden of ["Claim", "Claim next", "Reinvite", "Send a new invitation"]) {
      expect(html, `"${forbidden}" reached the row`).not.toContain(forbidden);
    }
    const tag = controlTag(html, "invite_to_book");
    expect(tag).toContain("w-full");
    expect(tag).toContain("min-h-[44px]");
    expect(tag).toContain("inline-flex");
    expect(waitingLabel(0)).toBe("Joined today");
    expect(waitingLabel(1)).toBe("Waiting 1 day");
    expect(waitingLabel(41)).toBe("Waiting 41 days");
    expect(waitingLabel(-3)).toBe("Joined today");
  });
});
describe("no database word reaches the rendered markup, anywhere", () => {
  it("scans every status, every invitation context, both capability states", () => {
    let markup = "";
    for (const status of WAITLIST_ENTRY_STATUSES) {
      for (const invitation of [
        {},
        ELAPSED,
        LIVE,
        { invitationRedeemed: true },
        { invitationFactsUnknown: true },
        { invitationFactsUnknown: true, invitationElapsed: true },
      ]) {
        markup += row({ status, invitation }) + row({ status, invitation }, CONNECTED);
      }
    }
    expect(markup.length).toBeGreaterThan(10_000);
    const lower = markup.toLowerCase();
    for (const word of ["claim", "reinvite", "re-invite", "record expired", "released", "converted", "requeue"]) {
      expect(lower, `"${word}" reached the rendered markup`).not.toContain(word);
    }
    expect(lower).toContain("invite to book");
    expect(lower).toContain("invitation expired");
  });
});
describe("accessible ids are namespaced per entry", () => {
  it("keeps two rows apart, even when their ids differ only in unsafe characters", () => {
    for (const [left, right] of [
      ["entry-1", "entry-2"],
      ["a/b", "a:b"],
      ["x y", "x-y"],
      ["café", "cafe"],
      ["e#1", "e@1"],
    ]) {
      const a = row({ id: left });
      const b = row({ id: right });
      const idsA = idsOf(a);
      const idsB = idsOf(b);
      expect(idsA.length, `${left} emitted no ids`).toBeGreaterThan(0);
      expect(idsB.length).toBe(idsA.length);
      for (const id of idsA) {
        expect(idsB, `"${left}" and "${right}" share the id ${id}`).not.toContain(id);
        expect(id, `"${id}" is not a usable HTML id`).toMatch(/^[A-Za-z][A-Za-z0-9_-]*$/);
      }
      for (const [html, own] of [
        [a, new Set(idsA)],
        [b, new Set(idsB)],
      ] as const) {
        for (const ref of describedBy(html)) {
          expect(own.has(ref), `reference "${ref}" escapes its own row`).toBe(true);
        }
      }
    }
  });
});
describe("what each state offers", () => {
  it("gives a booked or removed row no controls at all", () => {
    for (const status of ["converted", "removed"] as const) {
      const html = row({ status });
      expect(html).not.toContain("data-testid=\"admission-actions\"");
      for (const action of PRACTITIONER_ACTIONS) {
        expect(hasControl(html, action), `${status} offered ${action}`).toBe(false);
      }
      expect(html).toContain("Sarah Jones");
    }
  });
  it("offers Return to waitlist once the invitation has run out, with no resend warning", () => {
    const html = invited(ELAPSED, CONNECTED);
    expect(html).toContain("Return to waitlist");
    expect(html).toContain("Invitation expired");
    expect(html).not.toContain("Cancel invitation");
    expect(html).not.toContain('data-testid="admission-note-resend_invitation"');
  });
  it("renders every rendered control the model put in the surface, and no other", () => {
    for (const status of WAITLIST_ENTRY_STATUSES) {
      const html = row({ status, invitation: LIVE });
      const surface = entryActionSurface(status, LIVE);
      const items = surface.primary ? [surface.primary, ...surface.secondary] : surface.secondary;
      const expected = new Set(items.map((i) => i.action));
      for (const action of PRACTITIONER_ACTIONS) {
        expect(hasControl(html, action), `${status}: ${action}`).toBe(expected.has(action));
      }
    }
  });
});
describe("nothing is connected, and every control says so in its own words", () => {
  it("disables each control until an adapter is bound, naming the control, not sending", () => {
    const html = row();
    expect(html).toContain("“Invite to book” is not connected yet");
    expect(html).toContain("“Remove from waitlist” is not connected yet");
    expect(html.toLowerCase()).not.toContain("sending is not available");
    expect(controlTag(html, "invite_to_book")).toContain(DISABLED);
    expect(controlTag(row({}, CONNECTED), "invite_to_book")).not.toContain(DISABLED);
  });
  it("keeps the composer opener reachable in the half-wired state", () => {
    const halfWired = { ...CONNECTED, enforcesScope: false };
    expect(controlTag(row({}, halfWired), "invite_to_book")).not.toContain(DISABLED);
    expect(controlTag(invited(LIVE, halfWired), "resend_invitation")).toContain(DISABLED);
  });
  it("asserts nothing about an unreadable invitation, whatever flags came with it", () => {
    for (const invitation of [
      { invitationFactsUnknown: true },
      { invitationFactsUnknown: true, invitationRedeemed: true },
      { invitationFactsUnknown: true, invitationElapsed: true },
      { invitationFactsUnknown: true, invitationRedeemed: true, invitationElapsed: true },
    ]) {
      for (const capabilities of [null, CONNECTED]) {
        const html = invited(invitation, capabilities);
        for (const claim of ["have used", "already used their invitation", "ran out", "Invitation expired"]) {
          expect(html, `${JSON.stringify(invitation)}: claimed "${claim}"`).not.toContain(claim);
        }
        expect(html).toContain("Invitation created");
        expect(html).toContain("could not be checked");
        expect(controlTag(html, "resend_invitation")).toContain(DISABLED);
        expect(controlTag(html, "cancel_invitation")).toContain(DISABLED);
        expect(hasControl(html, "return_to_waitlist")).toBe(false);
      }
    }
    const readable = invited({ invitationRedeemed: true }, CONNECTED);
    expect(readable).toContain("have used their invitation");
    expect(readable).not.toContain("could not be checked");
  });
  it("fails closed on missing or PARTIAL invitation facts", () => {
    for (const invitation of [
      undefined,
      { invitationElapsed: false },
      { invitationElapsed: true },
      { invitationRedeemed: false },
      { invitationRedeemed: false, invitationElapsed: undefined },
    ]) {
      const html = invited(invitation, CONNECTED);
      const what = JSON.stringify(invitation);
      expect(controlTag(html, "resend_invitation"), `${what}: Resend was enabled`).toContain(DISABLED);
      expect(controlTag(html, "cancel_invitation"), `${what}: Cancel was enabled`).toContain(DISABLED);
      expect(html).toContain("could not be checked");
      expect(html).not.toContain("is active and has not been used");
      expect(html).not.toContain("live booking link");
      expect(hasControl(html, "return_to_waitlist")).toBe(false);
      expect(html).not.toContain('data-testid="admission-note-resend_invitation"');
    }
    const complete = invited(LIVE, CONNECTED);
    expect(controlTag(complete, "resend_invitation")).not.toContain(DISABLED);
    expect(controlTag(complete, "cancel_invitation")).not.toContain(DISABLED);
    expect(complete).toContain("is active and has not been used");
  });
  it("does not give a non-invited row invitation semantics when facts are omitted", () => {
    for (const status of ["waiting", "released", "expired"] as const) {
      const html = row({ status, invitation: undefined }, CONNECTED);
      const primary = status === "waiting" ? "invite_to_book" : "return_to_waitlist";
      expect(controlTag(html, primary), `${status} primary was disabled`).not.toContain(DISABLED);
      expect(html).not.toContain("could not be checked");
    }
  });
  it("keeps the eligibility reason over the wiring one", () => {
    const html = renderToStaticMarkup(
      AdmissionActions({
        entryId: ENTRY.id,
        entryName: ENTRY.name,
        status: "invited",
        context: { invitationRedeemed: true },
        capabilities: null,
      }),
    );
    expect(html).toContain("already used their invitation");
    expect(html).not.toContain("“Replace invitation” is not connected yet");
  });
});
describe("resending tells the truth about the link it replaces", () => {
  it("offers replace and cancel on a live invitation, warning in the button's own description", () => {
    const html = invited(LIVE, CONNECTED);
    expect(html).toContain("Replace invitation");
    expect(html).not.toContain("Resend invitation");
    expect(html).toContain("Cancel invitation");
    expect(hasControl(html, "invite_to_book")).toBe(false);
    expect(html).toContain("Invitation created");
    expect(html).toContain("stops working");
    const described = /aria-describedby="([^"]+)"/.exec(controlTag(html, "resend_invitation"))?.[1];
    expect(described, "the enabled Resend button has no description").toBeTruthy();
    const noteId = /<span id="([^"]+)"[^>]*data-testid="admission-note-resend_invitation"/.exec(
      html,
    )?.[1];
    expect(noteId, "the warning carries no id").toBeTruthy();
    expect(described!.split(/\s+/)).toContain(noteId);
  });
  it("describes a control by BOTH its refusal and its warning when both apply", () => {
    const html = invited(LIVE, { ...CONNECTED, canResend: false });
    const ids = describedBy(controlTag(html, "resend_invitation"));
    expect(ids.length, "expected both a refusal and a warning id").toBeGreaterThan(1);
    for (const id of ids) expect(html).toContain(`id="${id}"`);
  });
  it("every aria-describedby on a row resolves within that row", () => {
    let checked = 0;
    for (const status of WAITLIST_ENTRY_STATUSES) {
      for (const invitation of [
        undefined,
        LIVE,
        ELAPSED,
        { invitationRedeemed: true },
        { invitationFactsUnknown: true },
      ]) {
        for (const capabilities of [null, CONNECTED]) {
          const html = row({ status, invitation }, capabilities);
          const ids = new Set(idsOf(html));
          for (const ref of describedBy(html)) {
            checked += 1;
            expect(ids.has(ref), `${status}: aria-describedby "${ref}" resolves to nothing`).toBe(
              true,
            );
          }
        }
      }
    }
    expect(checked, "the sweep found no descriptions to check").toBeGreaterThan(20);
  });
});
describe("destructive actions are confirmed, and say what they cost", () => {
  it("puts removal behind a disclosure that names the consequence", () => {
    const html = row({}, CONNECTED);
    expect(html).toContain('data-testid="admission-confirm-remove_from_waitlist"');
    expect(html).toContain("<summary");
    expect(html).toContain("loses their place in the queue");
    expect(html).toContain("cannot be undone");
    expect(html).toContain("Sarah Jones is taken off the waitlist");
  });
  it("tells the truth about cancelling, and agrees with the row the person lands on", () => {
    const html = invited(LIVE, CONNECTED);
    expect(html).toContain("booking link stops working straight away");
    expect(html).toContain("set aside");
    expect(html).toContain("will not be active on the waitlist");
    expect(html).toContain("until you return them to it");
    expect(html).not.toContain("They keep their place");
    const landed = row({ status: "released" });
    expect(landed.toLowerCase()).toContain("out of the queue");
    expect(landed).toContain("Return to waitlist");
  });
  it("makes an unavailable destructive control inert for EVERY input method", () => {
    const html = row({}, null);
    expect(html).not.toContain('data-testid="admission-confirm-remove_from_waitlist"');
    expect(html).not.toContain("<details");
    expect(html).not.toContain("<summary");
    const tag = controlTag(html, "remove_from_waitlist");
    expect(tag).toMatch(/^<button/);
    expect(tag).toContain(DISABLED);
  });
  it("never renders a summary that claims to be disabled", () => {
    for (const status of WAITLIST_ENTRY_STATUSES) {
      for (const caps of [null, CONNECTED]) {
        for (const tag of row({ status, invitation: LIVE }, caps).match(/<summary[^>]*>/g) ?? []) {
          expect(tag, `${status}: a summary carries a disabled attribute`).not.toMatch(
            /\sdisabled[=\s>]/,
          );
          expect(tag, `${status}: a summary is only pointer-inert`).not.toContain(
            "pointer-events-none",
          );
        }
      }
    }
  });
});
