import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";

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

const render = (el: ReactElement | null) =>
  el === null ? "" : renderToStaticMarkup(el);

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
  const html = render(AdmissionRow({ entry: ENTRY }));

  it("shows the name, their availability and how long they have waited", () => {
    expect(html).toContain("Sarah Jones");
    expect(html).toContain("Weekday availability");
    expect(html).toContain("Waiting 41 days");
  });

  it("offers exactly one action, and it is Invite to book", () => {
    expect(html).toContain("Invite to book");
    expect(hasControl(html, "invite_to_book")).toBe(true);
    for (const forbidden of ["Claim", "Claim next", "Reinvite", "Send a new invitation"]) {
      expect(html, `"${forbidden}" reached the row`).not.toContain(forbidden);
    }
  });

  it("counts the days honestly at both edges", () => {
    expect(waitingLabel(0)).toBe("Joined today");
    expect(waitingLabel(1)).toBe("Waiting 1 day");
    expect(waitingLabel(41)).toBe("Waiting 41 days");
    expect(waitingLabel(-3)).toBe("Joined today");
  });

  it("renders the primary control full width for a thumb", () => {
    const tag = controlTag(html, "invite_to_book");
    expect(tag).toContain("w-full");
    expect(tag).toContain("min-h-[44px]");
    expect(tag).toContain("inline-flex");
  });
});

describe("no database word reaches the rendered markup, anywhere", () => {
  it("scans every status, every invitation context, both capability states", () => {
    let markup = "";
    let rendered = 0;
    for (const status of WAITLIST_ENTRY_STATUSES) {
      for (const invitation of [
        {},
        { invitationElapsed: true, invitationRedeemed: false },
        { invitationElapsed: false, invitationRedeemed: false },
        { invitationRedeemed: true },
        { invitationFactsUnknown: true },
        { invitationFactsUnknown: true, invitationElapsed: true },
      ]) {
        for (const capabilities of [null, CONNECTED]) {
          markup += render(
            AdmissionRow({ entry: { ...ENTRY, status, invitation }, capabilities }),
          );
          rendered += 1;
        }
      }
    }
    expect(rendered).toBe(WAITLIST_ENTRY_STATUSES.length * 6 * 2);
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
  it("does not collide across rows", () => {
    const first = render(AdmissionRow({ entry: { ...ENTRY, id: "entry-1" } }));
    const second = render(AdmissionRow({ entry: { ...ENTRY, id: "entry-2" } }));

    const ids = (html: string) =>
      [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);

    const firstIds = ids(first);
    const secondIds = ids(second);
    expect(firstIds.length).toBeGreaterThan(0);
    expect(firstIds.length).toBe(secondIds.length);
    for (const id of firstIds) {
      expect(secondIds, `id "${id}" is shared between two rows`).not.toContain(id);
    }
  });

  it("keeps two rows apart when their ids differ only in unsafe characters", () => {
    const pairs = [
      ["a/b", "a:b"],
      ["x y", "x-y"],
      ["caf\u00e9", "cafe"],
      ["e#1", "e@1"],
    ];
    for (const [left, right] of pairs) {
      const a = render(AdmissionRow({ entry: { ...ENTRY, id: left }, capabilities: null }));
      const b = render(AdmissionRow({ entry: { ...ENTRY, id: right }, capabilities: null }));
      const ids = (html: string) => [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
      const idsA = ids(a);
      const idsB = ids(b);
      expect(idsA.length, `${left} emitted no ids`).toBeGreaterThan(0);
      for (const id of idsA) {
        expect(idsB, `"${left}" and "${right}" share the id ${id}`).not.toContain(id);
      }
      for (const [html, own] of [
        [a, new Set(idsA)],
        [b, new Set(idsB)],
      ] as const) {
        const refs = [...html.matchAll(/aria-describedby="([^"]+)"/g)].flatMap((m) =>
          m[1].split(/\s+/).filter(Boolean),
        );
        for (const ref of refs) {
          expect(own.has(ref), `reference "${ref}" escapes its own row`).toBe(true);
        }
      }
    }
  });

  it("points every describedby at an id that exists on the same row", () => {
    for (const status of WAITLIST_ENTRY_STATUSES) {
      const html = render(
        AdmissionRow({ entry: { ...ENTRY, status, invitation: { invitationElapsed: false, invitationRedeemed: false } } }),
      );
      const described = [...html.matchAll(/aria-describedby="([^"]+)"/g)].flatMap((m) =>
        m[1].split(/\s+/).filter(Boolean),
      );
      for (const target of described) {
        expect(html, `${status}: nothing carries id="${target}"`).toContain(`id="${target}"`);
      }
    }
  });

  it("survives an entry id that is not id-safe", () => {
    const html = render(AdmissionRow({ entry: { ...ENTRY, id: "weird id/with:chars" } }));
    const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) {
      expect(id, `"${id}" is not a usable HTML id`).toMatch(/^[A-Za-z][A-Za-z0-9_-]*$/);
    }
  });
});

describe("what each state offers", () => {
  it("gives a booked or removed row no controls at all", () => {
    for (const status of ["converted", "removed"] as const) {
      const html = render(AdmissionRow({ entry: { ...ENTRY, status } }));
      expect(html).not.toContain("data-testid=\"admission-actions\"");
      for (const action of PRACTITIONER_ACTIONS) {
        expect(hasControl(html, action), `${status} offered ${action}`).toBe(false);
      }
      expect(html).toContain("Sarah Jones");
    }
  });

  it("offers resend and cancel on a live invitation, and no primary", () => {
    const html = render(
      AdmissionRow({
        entry: { ...ENTRY, status: "invited", invitation: { invitationElapsed: false, invitationRedeemed: false } },
      }),
    );
    expect(html).toContain("Replace invitation");
    expect(html).not.toContain("Resend invitation");
    expect(html).toContain("Cancel invitation");
    expect(hasControl(html, "invite_to_book")).toBe(false);
    expect(html).toContain("Invitation created");
  });

  it("offers Return to waitlist once the invitation has run out", () => {
    const html = render(
      AdmissionRow({
        entry: { ...ENTRY, status: "invited", invitation: { invitationElapsed: true, invitationRedeemed: false } },
      }),
    );
    expect(html).toContain("Return to waitlist");
    expect(html).toContain("Invitation expired");
    expect(html).not.toContain("Cancel invitation");
  });

  it("renders every rendered control the model put in the surface, and no other", () => {
    for (const status of WAITLIST_ENTRY_STATUSES) {
      const context = { invitationElapsed: false, invitationRedeemed: false };
      const html = render(AdmissionRow({ entry: { ...ENTRY, status, invitation: context } }));
      const surface = entryActionSurface(status, context);
      const expected = new Set(
        [...(surface.primary ? [surface.primary] : []), ...surface.secondary].map(
          (i) => i.action,
        ),
      );
      for (const action of PRACTITIONER_ACTIONS) {
        expect(
          hasControl(html, action),
          `${status}: ${action} rendered=${hasControl(html, action)} expected=${expected.has(action)}`,
        ).toBe(expected.has(action));
      }
    }
  });
});

describe("nothing is connected, and every control says so in its own words", () => {
  it("disables every control while no adapter is bound", () => {
    const html = render(AdmissionRow({ entry: ENTRY }));
    expect(controlTag(html, "invite_to_book")).toContain('disabled=""');
  });

  it("explains the refusal by naming the control, not by talking about sending", () => {
    const html = render(AdmissionRow({ entry: ENTRY }));
    expect(html).toContain("“Invite to book” is not connected yet");
    expect(html).toContain("“Remove from waitlist” is not connected yet");
    expect(html.toLowerCase()).not.toContain("sending is not available");
  });

  it("enables the controls once an adapter is bound", () => {
    const html = render(AdmissionRow({ entry: ENTRY, capabilities: CONNECTED }));
    expect(controlTag(html, "invite_to_book")).not.toContain('disabled=""');
    expect(controlTag(render(AdmissionRow({ entry: ENTRY })), "invite_to_book")).toContain(
      'disabled=""',
    );
  });

  it("keeps the composer opener reachable in the half-wired state", () => {
    const halfWired = render(
      AdmissionRow({ entry: ENTRY, capabilities: { ...CONNECTED, enforcesScope: false } }),
    );
    expect(controlTag(halfWired, "invite_to_book")).not.toContain('disabled=""');
    const invited = render(
      AdmissionRow({
        entry: { ...ENTRY, status: "invited", invitation: { invitationElapsed: false, invitationRedeemed: false } },
        capabilities: { ...CONNECTED, enforcesScope: false },
      }),
    );
    expect(controlTag(invited, "resend_invitation")).toContain('disabled=""');
  });

  it("fails closed when the entry supplies NO invitation facts at all", () => {
    const withoutFacts: AdmissionEntry = {
      id: ENTRY.id,
      name: ENTRY.name,
      email: ENTRY.email,
      availabilityLabel: ENTRY.availabilityLabel,
      waitingDays: ENTRY.waitingDays,
      status: "invited",
    };
    const html = render(AdmissionRow({ entry: withoutFacts, capabilities: CONNECTED }));

    expect(hasControl(html, "resend_invitation")).toBe(true);
    expect(hasControl(html, "cancel_invitation")).toBe(true);
    expect(controlTag(html, "resend_invitation")).toContain('disabled=""');
    expect(controlTag(html, "cancel_invitation")).toContain('disabled=""');
    expect(html).toContain("could not be checked");

    expect(hasControl(html, "return_to_waitlist")).toBe(false);
    expect(html).not.toContain('data-testid="admission-note-resend_invitation"');

    const known = render(
      AdmissionRow({
        entry: {
          ...ENTRY,
          status: "invited",
          invitation: { invitationElapsed: false, invitationRedeemed: false },
        },
        capabilities: CONNECTED,
      }),
    );
    expect(controlTag(known, "resend_invitation")).not.toContain('disabled=""');
    expect(controlTag(known, "cancel_invitation")).not.toContain('disabled=""');
  });

  it("asserts nothing about an unreadable invitation, whatever flags came with it", () => {
    for (const invitation of [
      { invitationFactsUnknown: true },
      { invitationFactsUnknown: true, invitationRedeemed: true },
      { invitationFactsUnknown: true, invitationElapsed: true },
      { invitationFactsUnknown: true, invitationRedeemed: true, invitationElapsed: true },
    ]) {
      const html = render(
        AdmissionRow({
          entry: { ...ENTRY, status: "invited", invitation },
          capabilities: CONNECTED,
        }),
      );
      const what = JSON.stringify(invitation);
      expect(html, `${what}: claimed the invitation was used`).not.toContain("have used");
      expect(html, `${what}: claimed it already used`).not.toContain(
        "already used their invitation",
      );
      expect(html, `${what}: claimed it ran out`).not.toContain("ran out");
      expect(html, `${what}: read as expired`).not.toContain("Invitation expired");
      expect(html).toContain("could not be checked");
      expect(controlTag(html, "resend_invitation")).toContain('disabled=""');
      expect(controlTag(html, "cancel_invitation")).toContain('disabled=""');
      expect(hasControl(html, "return_to_waitlist")).toBe(false);
    }

    const readable = render(
      AdmissionRow({
        entry: { ...ENTRY, status: "invited", invitation: { invitationRedeemed: true } },
        capabilities: CONNECTED,
      }),
    );
    expect(readable).toContain("have used their invitation");
    expect(readable).not.toContain("could not be checked");
  });

  it("fails closed on PARTIAL invitation facts too, not just missing ones", () => {
    for (const invitation of [
      { invitationElapsed: false },
      { invitationElapsed: true },
      { invitationRedeemed: false },
      { invitationRedeemed: false, invitationElapsed: undefined },
    ]) {
      const html = render(
        AdmissionRow({
          entry: { ...ENTRY, status: "invited", invitation },
          capabilities: CONNECTED,
        }),
      );
      expect(
        controlTag(html, "resend_invitation"),
        `${JSON.stringify(invitation)}: Resend was enabled`,
      ).toContain('disabled=""');
      expect(
        controlTag(html, "cancel_invitation"),
        `${JSON.stringify(invitation)}: Cancel was enabled`,
      ).toContain('disabled=""');
      expect(html).toContain("could not be checked");
      expect(html).not.toContain("is active and has not been used");
      expect(html).not.toContain("live booking link");
    }

    const complete = render(
      AdmissionRow({
        entry: {
          ...ENTRY,
          status: "invited",
          invitation: { invitationElapsed: false, invitationRedeemed: false },
        },
        capabilities: CONNECTED,
      }),
    );
    expect(controlTag(complete, "resend_invitation")).not.toContain('disabled=""');
    expect(controlTag(complete, "cancel_invitation")).not.toContain('disabled=""');
    expect(complete).toContain("is active and has not been used");
  });

  it("does not give a non-invited row invitation semantics when facts are omitted", () => {
    for (const status of ["waiting", "released", "expired"] as const) {
      const html = render(
        AdmissionRow({ entry: { ...ENTRY, status, invitation: undefined }, capabilities: CONNECTED }),
      );
      const primary = status === "waiting" ? "invite_to_book" : "return_to_waitlist";
      expect(controlTag(html, primary), `${status} primary was disabled`).not.toContain(
        'disabled=""',
      );
      expect(html).not.toContain("could not be checked");
    }
  });

  it("keeps the live-invitation shape when the facts could not be read", () => {
    const html = render(
      AdmissionRow({
        entry: {
          ...ENTRY,
          status: "invited",
          invitation: { invitationFactsUnknown: true, invitationElapsed: true },
        },
      }),
    );
    expect(html).toContain("Invitation created");
    expect(html).not.toContain("Invitation expired");
    expect(html).toContain("could not be checked");
    expect(hasControl(html, "cancel_invitation")).toBe(true);
    expect(hasControl(html, "return_to_waitlist")).toBe(false);
  });

  it("keeps the eligibility reason over the wiring one", () => {
    const html = render(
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
  it("warns while a working link exists", () => {
    const html = render(
      AdmissionRow({
        entry: { ...ENTRY, status: "invited", invitation: { invitationElapsed: false, invitationRedeemed: false } },
        capabilities: CONNECTED,
      }),
    );
    expect(html).toContain('data-testid="admission-note-resend_invitation"');
    expect(html).toContain("stops working");
  });

  it("names the warning in the button's own description", () => {
    const html = render(
      AdmissionRow({
        entry: {
          ...ENTRY,
          status: "invited",
          invitation: { invitationElapsed: false, invitationRedeemed: false },
        },
        capabilities: CONNECTED,
      }),
    );
    const tag = controlTag(html, "resend_invitation");
    const described = /aria-describedby="([^"]+)"/.exec(tag)?.[1];
    expect(described, "the enabled Resend button has no description").toBeTruthy();

    const noteId = /<span id="([^"]+)"[^>]*data-testid="admission-note-resend_invitation"/.exec(
      html,
    )?.[1];
    expect(noteId, "the warning carries no id").toBeTruthy();
    expect(described!.split(/\s+/)).toContain(noteId);
    expect(html).toContain(`id="${noteId}"`);
  });

  it("describes a control by BOTH its refusal and its warning when both apply", () => {
    const html = render(
      AdmissionRow({
        entry: {
          ...ENTRY,
          status: "invited",
          invitation: { invitationElapsed: false, invitationRedeemed: false },
        },
        capabilities: { ...CONNECTED, canResend: false },
      }),
    );
    const tag = controlTag(html, "resend_invitation");
    const ids = (/aria-describedby="([^"]+)"/.exec(tag)?.[1] ?? "").split(/\s+/).filter(Boolean);
    expect(ids.length, "expected both a refusal and a warning id").toBeGreaterThan(1);
    for (const id of ids) expect(html).toContain(`id="${id}"`);
  });

  it("every aria-describedby on a row resolves within that row", () => {
    let checked = 0;
    for (const status of WAITLIST_ENTRY_STATUSES) {
      for (const invitation of [
        undefined,
        { invitationElapsed: false, invitationRedeemed: false },
        { invitationElapsed: true, invitationRedeemed: false },
        { invitationRedeemed: true },
        { invitationFactsUnknown: true },
      ]) {
        for (const capabilities of [null, CONNECTED]) {
          const html = render(
            AdmissionRow({ entry: { ...ENTRY, status, invitation }, capabilities }),
          );
          const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
          for (const ref of [...html.matchAll(/aria-describedby="([^"]+)"/g)].flatMap((m) =>
            m[1].split(/\s+/),
          )) {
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

  it("stays quiet once there is nothing left to break", () => {
    const html = render(
      AdmissionRow({
        entry: { ...ENTRY, status: "invited", invitation: { invitationElapsed: true, invitationRedeemed: false } },
        capabilities: CONNECTED,
      }),
    );
    expect(html).not.toContain('data-testid="admission-note-resend_invitation"');
  });
});

describe("destructive actions are confirmed, and say what they cost", () => {
  it("puts removal behind a disclosure that names the consequence", () => {
    const html = render(AdmissionRow({ entry: ENTRY, capabilities: CONNECTED }));
    expect(html).toContain('data-testid="admission-confirm-remove_from_waitlist"');
    expect(html).toContain("loses their place in the queue");
    expect(html).toContain("cannot be undone");
    expect(html).toContain("Sarah Jones is taken off the waitlist");
  });

  it("tells the truth about cancelling: the link dies AND they leave the queue", () => {
    const html = render(
      AdmissionRow({
        entry: { ...ENTRY, status: "invited", invitation: { invitationElapsed: false, invitationRedeemed: false } },
        capabilities: CONNECTED,
      }),
    );
    expect(html).toContain("booking link stops working straight away");
    expect(html).toContain("set aside");
    expect(html).toContain("will not be active on the waitlist");
    expect(html).toContain("until you return them to it");
    expect(html).not.toContain("They keep their place");
  });

  it("agrees with the row the person lands on after cancelling", () => {
    const confirm = render(
      AdmissionRow({
        entry: { ...ENTRY, status: "invited", invitation: { invitationElapsed: false, invitationRedeemed: false } },
        capabilities: CONNECTED,
      }),
    );
    const landed = render(AdmissionRow({ entry: { ...ENTRY, status: "released" } }));
    expect(confirm).toContain("will not be active on the waitlist");
    expect(landed.toLowerCase()).toContain("out of the queue");
    expect(landed).toContain("Return to waitlist");
  });

  it("makes an unavailable destructive control inert for EVERY input method", () => {
    const html = render(AdmissionRow({ entry: ENTRY, capabilities: null }));

    expect(html).not.toContain('data-testid="admission-confirm-remove_from_waitlist"');
    expect(html).not.toContain("<details");
    expect(html).not.toContain("<summary");

    const tag = controlTag(html, "remove_from_waitlist");
    expect(tag).toMatch(/^<button/);
    expect(tag).toContain('disabled=""');

    const enabled = render(AdmissionRow({ entry: ENTRY, capabilities: CONNECTED }));
    expect(enabled).toContain('data-testid="admission-confirm-remove_from_waitlist"');
    expect(enabled).toContain("<summary");
  });

  it("never renders a summary that claims to be disabled", () => {
    for (const status of WAITLIST_ENTRY_STATUSES) {
      for (const caps of [null, CONNECTED]) {
        const html = render(
          AdmissionRow({
            entry: { ...ENTRY, status, invitation: { invitationElapsed: false, invitationRedeemed: false } },
            capabilities: caps,
          }),
        );
        for (const tag of html.match(/<summary[^>]*>/g) ?? []) {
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
