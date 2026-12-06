import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import type { ComponentProps, ReactElement } from "react";
import { isConsultationService } from "@/lib/booking/consultation";
import { InviteComposer } from "@/components/waitlist/invite-composer";
import {
  BOOKING_WINDOW_PRESETS,
  WEEKDAYS_IN_DISPLAY_ORDER,
  emptyDraft,
  waitlistDomId,
  type InviteDraft,
} from "@/lib/waitlist/b4-invitation-draft";
import type { AdapterCapabilities } from "@/lib/waitlist/invite-to-book-contract";
import {
  COMPOSER_FIELD_NAMES,
  composerReducer,
  initialComposerState,
  composerIdentity,
  inviteSubmissionFromFormData,
  scopeSummary,
  sendState,
  validateDraft,
  type ComposerEvent,
  type ComposerState,
  type InviteComposerAction,
} from "@/lib/waitlist/b4-invitation-draft";
import { InviteComposerView } from "@/components/waitlist/invite-composer";
const SERVICES = [
  { id: "svc-1", name: "Electrolysis consultation", modality: "consultation" },
  { id: "svc-2", name: "Laser consultation — full leg", modality: null },
];
const CONNECTED: AdapterCapabilities = {
  enforcesScope: true,
  canResend: true,
  canCancel: true,
  canReturnToWaitlist: true,
  canRemove: true,
};
const render = (el: ReactElement) => renderToStaticMarkup(el);
const ENTRY_ID = "entry-1";
const errId = (field: string) => waitlistDomId(ENTRY_ID, `composer-error-${field}`);
const labelId = (field: string) => waitlistDomId(ENTRY_ID, `composer-label-${field}`);
const draft = (over: Partial<InviteDraft> = {}): InviteDraft => ({
  ...emptyDraft(),
  serviceId: "svc-1",
  ...over,
});
const NOOP_ACTION = async (_formData: FormData) => {};
const CUSTOM = "custom" as const;
const composeWith = (props: Partial<ComponentProps<typeof InviteComposer>>) =>
  render(
    createElement(InviteComposer, {
      entryId: ENTRY_ID,
      entryName: "Sarah",
      draft: draft(),
      services: SERVICES,
      ...props,
    }),
  );
const compose = (
  over: Partial<InviteDraft> = {},
  capabilities: AdapterCapabilities | null = null,
  action: InviteComposerAction | null = NOOP_ACTION,
) => composeWith({ draft: draft(over), capabilities, action });
function pillFor(html: string, testId: string): string {
  const at = html.indexOf(`data-testid="${testId}"`);
  if (at === -1) throw new Error(`no control rendered for "${testId}"`);
  const spanAt = html.indexOf("<span", at);
  if (spanAt === -1) throw new Error(`no pill rendered for "${testId}"`);
  return html.slice(spanAt, html.indexOf(">", spanAt) + 1);
}
function controlTag(html: string, testId: string): string {
  const tag = [...html.matchAll(/<(?:button|input|select)[^>]*>/g)]
    .map((m) => m[0])
    .find((t) => t.includes(`data-testid="${testId}"`));
  if (!tag) throw new Error(`no control rendered for "${testId}"`);
  return tag;
}
describe("the composer is one screen, not a wizard", () => {
  const html = compose();
  it("names the person it is inviting", () => {
    expect(html).toContain("Invite Sarah to book");
  });
  it("shows all THREE questions at once — the expiry question was removed, not hidden", () => {
    for (const field of ["service", "window", "days"]) {
      expect(html, `field ${field} is missing`).toContain(
        `data-testid="composer-field-${field}"`,
      );
    }
  });
  it.each([
    ["no step rail", "composer-rail"],
    ["no step numbers", "composer-step"],
    ["no review step", "Review"],
    ["no who question, because the row already answered", "Who to invite"],
    ["no chosen-people count", "people chosen"],
    ["never Claim or Claim next", "Claim"],
    ["never Reinvite", "Reinvite"],
    ["never a new-invitation offer", "Send a new invitation"],
  ])("renders %s", (_label, forbidden) => {
    expect(html).not.toContain(forbidden);
  });
});
describe("the service selector", () => {
  const html = compose();
  it("lists the studio's services behind a PROMPT, not an any-service answer", () => {
    expect(html).toContain("Choose a service");
    expect(html).not.toContain("Any service");
    expect(html).not.toContain("any service");
    for (const service of SERVICES) expect(html).toContain(service.name);
  });
  it("an unchosen service is invalid and the send is shut", () => {
    const unchosen = compose({ serviceId: null }, CONNECTED);
    expect(unchosen).toContain("Choose a service");
    expect(unchosen).toContain('data-testid="composer-error-service"');
    expect(controlTag(unchosen, "composer-send")).toContain('disabled=""');
    expect(unchosen).not.toContain('data-testid="composer-summary"');
    expect(controlTag(unchosen, "composer-service")).toContain("required");
  });
  it("choosing a service repairs it, and returning to the prompt breaks it again", () => {
    const chosen = composerReducer(initialComposerState(draft({ serviceId: null })), {
      type: "service",
      serviceId: "svc-2",
    });
    expect(answers(chosen).validation.ok).toBe(true);
    expect(answers(chosen).sendDisabled).toBe(false);
    expect(answers(chosen).submitted.serviceId).toBe("svc-2");
    expect(answers(chosen).visibleSummary).toContain("Laser consultation");
    const backToPrompt = composerReducer(chosen, { type: "service", serviceId: null });
    expect(answers(backToPrompt).validation.ok).toBe(false);
    expect(answers(backToPrompt).sendDisabled).toBe(true);
    expect(answers(backToPrompt).submitted.serviceId).toBeNull();
  });
  it.each([null, "svc-deleted"])("with NO eligible services and draft service %s, the send is impossible and a vanished service stays visible", (serviceId) => {
    const none = composeWith({
      draft: draft({ serviceId }),
      services: [],
      capabilities: CONNECTED,
      action: NOOP_ACTION,
    });
    expect(controlTag(none, "composer-send")).toContain('disabled=""');
    expect(none).toContain("Choose a service");
    expect(none).not.toContain("Any service");
    expect(none.includes("Previously selected service is unavailable")).toBe(serviceId !== null);
  });
  it("takes its accessible name from the visible heading, once", () => {
    expect(controlTag(html, "composer-service")).toContain(
      `aria-labelledby="${labelId("service")}"`,
    );
    expect(html).toContain(`id="${labelId("service")}"`);
    expect(html).not.toContain('<span class="sr-only">Service</span>');
    expect(html.split(`id="${labelId("service")}"`).length - 1).toBe(1);
  });
  it("uses the field primitive, so iOS cannot zoom the viewport on focus", () => {
    const tag = controlTag(html, "composer-service");
    expect(tag).toContain("text-base");
    expect(tag).toContain("pointer-fine:text-sm");
    expect(tag).toContain("min-h-[44px]");
  });
});
describe("booking window", () => {
  it("offers the product's three presets plus custom", () => {
    const html = compose();
    expect(html).toContain("Next 7 days");
    expect(html).toContain("Next 2 weeks");
    expect(html).toContain("Next 30 days");
    expect(html).toContain('data-testid="composer-window-custom"');
    for (const preset of BOOKING_WINDOW_PRESETS) {
      expect(html).toContain(`data-testid="composer-window-${preset.days}"`);
    }
  });
  it("marks the selected preset by CHECKING it, not by colour alone", () => {
    const html = compose({ windowDays: 14 });
    expect(controlTag(html, "composer-window-14")).toContain('checked=""');
    expect(controlTag(html, "composer-window-7")).not.toContain('checked=""');
    expect(controlTag(html, "composer-window-14")).toContain('type="radio"');
    expect(pillFor(html, "composer-window-14")).toContain("peer-checked:border-accent");
  });
  it("renders the custom field only while Custom is selected", () => {
    expect(compose({ windowDays: 7 })).not.toContain('data-testid="composer-window-days"');
    const custom = compose({ windowDays: 45 });
    expect(custom).toContain('data-testid="composer-window-days"');
    expect(controlTag(custom, "composer-window-custom")).toContain('checked=""');
    expect(controlTag(compose({ windowDays: 7 }), "composer-window-custom")).not.toContain(
      'checked=""',
    );
  });
});
describe("allowed days", () => {
  it("offers every day, weekdays, weekends and custom", () => {
    const html = compose();
    for (const preset of ["every", "weekdays", "weekends", "custom"]) {
      expect(html).toContain(`data-testid="composer-days-${preset}"`);
    }
    expect(html).toContain("Every day");
    expect(html).toContain("Weekdays");
    expect(html).toContain("Weekends");
  });
  it.each([
    ["every", {}],
    ["weekdays", { allowedWeekdays: [1, 2, 3, 4, 5] }],
    ["weekends", { allowedWeekdays: [0, 6] }],
  ] as const)("derives the checked %s preset from the value rather than a second field", (preset, over) => {
    expect(controlTag(compose(over), `composer-days-${preset}`)).toContain('checked=""');
  });
  it("renders the weekday toggles only for a custom set, Monday first", () => {
    expect(compose()).not.toContain('data-testid="composer-weekdays"');
    const html = compose({ allowedWeekdays: [1, 3] });
    expect(html).toContain('data-testid="composer-weekdays"');
    const order = [...html.matchAll(/data-testid="composer-weekday-(\d)"/g)].map((m) =>
      Number(m[1]),
    );
    expect(order).toEqual(WEEKDAYS_IN_DISPLAY_ORDER.map((d) => d.index));
    expect(order).toEqual([1, 2, 3, 4, 5, 6, 0]);
    expect(controlTag(html, "composer-weekday-1")).toContain('checked=""');
    expect(controlTag(html, "composer-weekday-2")).not.toContain('checked=""');
    expect(controlTag(html, "composer-weekday-1")).toContain('type="checkbox"');
  });
  it("gives the three-letter toggles a width floor as well as a height one", () => {
    const tag = pillFor(compose({ allowedWeekdays: [1] }), "composer-weekday-1");
    expect(tag).toContain("min-h-[44px]");
    expect(tag).toContain("min-w-[3.25rem]");
  });
});
describe("invitation expiry — THE QUESTION IS GONE, NOT DEFAULTED", () => {
  const html = compose();
  it("renders NO expiry selector, custom TTL control, field, section, label or help text", () => {
    for (const hours of [24, 48, 72, 168]) {
      expect(html, `a ${hours}h preset still renders`).not.toContain(
        `data-testid="composer-expiry-${hours}"`,
      );
    }
    for (const forbidden of [
      'data-testid="composer-expiry-custom"',
      'data-testid="composer-expiry-hours"',
      'name="expires_in_hours"',
      'name="expires_in_hours_custom"',
      "Invitation expires",
      "composer-error-expiry",
    ]) {
      expect(html).not.toContain(forbidden);
    }
    expect(html.toLowerCase()).not.toMatch(/from \d+ hours? to \d+ days?/);
  });
  it("ANTI-VACUITY — compose() really produces the composer these greps search", () => {
    expect(html).toContain('data-testid="composer-field-window"');
    expect(html).toContain('data-testid="composer-field-days"');
    expect(html).toContain("Booking window");
    expect(html).toContain("Allowed days");
    expect(html).toContain('data-testid="composer-send"');
  });
});
describe("two composers on one page cannot cross-reference each other", () => {
  it("namespaces every id per entry", () => {
    const shared = { ...emptyDraft(), serviceId: "svc-deleted" };
    const a = composeWith({ entryId: "entry-A", draft: shared, capabilities: null });
    const b = composeWith({ entryId: "entry-B", entryName: "Nadia", draft: shared, capabilities: null });
    const ids = (html: string) => [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
    const idsA = ids(a);
    const idsB = ids(b);
    expect(idsA.length).toBeGreaterThan(2);
    expect(idsA.length).toBe(idsB.length);
    for (const id of idsA) {
      expect(idsB, `id "${id}" is shared between two composers`).not.toContain(id);
    }
    for (const html of [a, b]) {
      const own = new Set(ids(html));
      const refs = [
        ...html.matchAll(/aria-(?:describedby|labelledby|errormessage)="([^"]+)"/g),
      ].flatMap((m) => m[1].split(/\s+/).filter(Boolean));
      expect(refs.length).toBeGreaterThan(2);
      for (const ref of refs) {
        expect(own.has(ref), `reference "${ref}" escapes its own composer`).toBe(true);
      }
    }
    const odd = composeWith({
      entryId: "weird id/with:chars",
      entryName: "X",
      draft: emptyDraft(),
      capabilities: null,
    });
    for (const id of ids(odd)) {
      expect(id, `"${id}" is not a usable HTML id`).toMatch(/^[A-Za-z][A-Za-z0-9_-]*$/);
    }
  });
});
describe("every validation error is wired to the control it explains", () => {
  function tagFor(html: string, testId: string): string {
    const tag = [...html.matchAll(/<[a-z]+[^>]*>/g)]
      .map((m) => m[0])
      .find((t) => t.includes(`data-testid="${testId}"`));
    if (!tag) throw new Error(`nothing rendered with test id "${testId}"`);
    return tag;
  }
  function references(html: string): string[] {
    return [
      ...html.matchAll(/aria-(?:describedby|errormessage|labelledby)="([^"]+)"/g),
    ].flatMap((m) => m[1].split(/\s+/));
  }
  it.each([
    ["a service that vanished", { serviceId: "svc-deleted" }, "composer-service", "service"],
    ["an out-of-range window", { windowDays: 900 }, "composer-window-days", "window"],
  ] as const)("%s marks its control invalid and points it at its error", (_n, over, testId, field) => {
    const html = compose(over, CONNECTED);
    const control = tagFor(html, testId);
    expect(control).toContain('aria-invalid="true"');
    expect(control).toContain(`aria-describedby="${errId(field)}"`);
    expect(html).toContain(`id="${errId(field)}"`);
  });
  it("3 — an empty weekday set points the GROUP at its error, not seven buttons", () => {
    const html = compose({ allowedWeekdays: [] }, CONNECTED);
    const group = tagFor(html, "composer-weekday-group");
    expect(group).toContain('role="group"');
    expect(group).toContain(`aria-describedby="${errId("days")}"`);
    expect(group).not.toContain("aria-invalid");
    expect(html).toContain(`id="${errId("days")}"`);
    expect(html.split(`aria-describedby="${errId("days")}"`).length - 1).toBe(1);
  });
  it("4 — a corrected field leaves no stale invalid state and no dangling reference", () => {
    const html = compose({ serviceId: "svc-1", windowDays: 14 }, CONNECTED);
    expect(tagFor(html, "composer-service")).not.toContain("aria-invalid");
    expect(tagFor(html, "composer-service")).not.toContain("aria-describedby");
    expect(html).not.toContain(`id="${errId("service")}"`);
    expect(html).not.toContain(errId("window"));
    expect(html).not.toContain(errId("expiry"));
    expect(html).not.toContain(errId("days"));
  });
  it("5 — every aria reference resolves inside the same composer instance", () => {
    const cases: Array<Partial<InviteDraft>> = [
      {},
      { serviceId: "svc-deleted" },
      { windowDays: 900 },
      { allowedWeekdays: [] },
      { serviceId: "svc-deleted", windowDays: 0, allowedWeekdays: [] },
      { serviceId: "svc-1", windowDays: 45, allowedWeekdays: [1, 3] },
    ];
    let checked = 0;
    for (const over of cases) {
      for (const caps of [null, CONNECTED]) {
        const html = compose(over, caps);
        const ids = new Set(
          [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]),
        );
        for (const ref of references(html)) {
          checked += 1;
          expect(ids.has(ref), `aria reference "${ref}" resolves to nothing`).toBe(true);
        }
      }
    }
    expect(checked).toBeGreaterThan(10);
  });
  it("attaches each message ONLY to the field it explains", () => {
    const html = compose(
      { serviceId: "svc-deleted", windowDays: 0, allowedWeekdays: [] },
      CONNECTED,
    );
    const pairs: Array<[string, string]> = [
      ["composer-service", "service"],
      ["composer-window-days", "window"],
      ["composer-weekday-group", "days"],
      // NO EXPIRY PAIR. There is no expiry control to attach an error to, and
      // no expiry error to attach — the field was removed with the question.
    ];
    for (const [testId, field] of pairs) {
      const tag = tagFor(html, testId);
      expect(tag).toContain(errId(field));
      for (const [, other] of pairs) {
        if (other === field) continue;
        expect(tag, `${testId} also references the ${other} error`).not.toContain(
          errId(other),
        );
      }
    }
  });
});
describe("the send control", () => {
  it("is disabled and says which control is unconnected", () => {
    const html = compose();
    expect(controlTag(html, "composer-send")).toContain('disabled=""');
    expect(html).toContain("“Invite to book” is not connected yet");
    expect(html.toLowerCase()).not.toContain("sending is not available");
  });
  it("refuses to send a scope the adapter cannot carry", () => {
    const html = compose({}, { ...CONNECTED, enforcesScope: false });
    expect(controlTag(html, "composer-send")).toContain('disabled=""');
    expect(html).toContain("cannot apply a service or booking window");
  });
  it("is full width and comes before Cancel in the DOM", () => {
    const html = compose({}, CONNECTED);
    expect(controlTag(html, "composer-send")).toContain("w-full");
    expect(html.indexOf('data-testid="composer-send"')).toBeLessThan(
      html.indexOf('data-testid="composer-cancel"'),
    );
    expect(html).toContain("Send invitation");
    expect(html).toContain("Cancel");
  });
  it("refuses a service that vanished instead of quietly widening the scope", () => {
    const html = compose({ serviceId: "svc-deleted" }, CONNECTED);
    expect(controlTag(html, "composer-send")).toContain('disabled=""');
    expect(html).toContain('data-testid="composer-error-service"');
    expect(html).toContain("no longer available");
    expect(html).not.toContain('data-testid="composer-summary"');
    const ok = compose({ serviceId: "svc-1" }, CONNECTED);
    expect(controlTag(ok, "composer-send")).not.toContain('disabled=""');
    expect(ok).toContain('data-testid="composer-summary"');
  });
  it("summarises the scope without claiming anything has been sent", () => {
    const html = compose({ serviceId: "svc-2", windowDays: 14, allowedWeekdays: [1, 2] });
    expect(html).toContain("Laser consultation — full leg");
    expect(html).toContain("next 2 weeks");
    expect(html).toContain("Mon, Tue");
    expect(html).not.toContain("has been sent");
    expect(html).not.toContain("Invitation created");
    expect(html).not.toContain("Invitation sent");
  });
});
describe("the service list is the BOOKING surface's list", () => {
  const MIXED = [
    { id: "svc-1", name: "Electrolysis consultation", modality: "consultation" },
    { id: "svc-2", name: "Laser — full leg", modality: "laser" },
    { id: "svc-3", name: "New client consultation", modality: null },
  ];
  const renderWith = (draft = emptyDraft()) =>
    composeWith({ entryId: "e1", entryName: "Ada", draft, services: MIXED });
  it("offers only services isConsultationService accepts, service by service", () => {
    const html = renderWith();
    expect(html).toContain("Electrolysis consultation");
    expect(html).not.toContain("Laser — full leg");
    expect(html).toContain("New client consultation");
    for (const s of MIXED) {
      expect(html.includes(s.name), `${s.name}`).toBe(isConsultationService(s));
    }
  });
  it("a draft naming an EXCLUDED service is invalid, not silently 'any service'", () => {
    const html = renderWith({ ...emptyDraft(), serviceId: "svc-2" });
    expect(html).not.toContain("Laser — full leg");
    expect(html).toContain("composer-error-service");
  });
});
function formDataFrom(html: string): FormData {
  const formData = new FormData();
  const attr = (tag: string, name: string): string | null =>
    new RegExp(`${name}="([^"]*)"`).exec(tag)?.[1] ?? null;
  const isDisabled = (tag: string): boolean => /\bdisabled(=""|\s|>|\/)/.test(tag);
  for (const match of html.matchAll(/<input\b[^>]*>/g)) {
    const el = match[0];
    const name = attr(el, "name");
    if (!name || isDisabled(el)) continue;
    const type = attr(el, "type") ?? "text";
    if ((type === "radio" || type === "checkbox") && !el.includes('checked=""')) continue;
    formData.append(name, attr(el, "value") ?? "");
  }
  for (const sel of html.matchAll(/<select\b([^>]*)>([\s\S]*?)<\/select>/g)) {
    const openTag = `<select${sel[1]}>`;
    const name = attr(openTag, "name");
    if (!name || isDisabled(openTag)) continue;
    const options = [...sel[2].matchAll(/<option\b([^>]*)>/g)].map((m) => ({
      value: attr(`<option${m[1]}>`, "value") ?? "",
      disabled: isDisabled(`<option${m[1]}>`),
      selected: /\bselected(=""|\s|>|\/)/.test(`<option${m[1]}>`),
    }));
    const chosen = options.find((o) => o.selected) ?? options.find((o) => !o.disabled);
    if (!chosen || chosen.disabled) continue;
    formData.append(name, chosen.value);
  }
  return formData;
}
function submissionOf(html: string) {
  const result = inviteSubmissionFromFormData(formDataFrom(html));
  if (!result.ok) throw new Error(`parser refused: ${result.reason}`);
  return result.submission;
}
describe("a real caller can bind this composer and receive the draft", () => {
  it("A/B. accepts a binding, carries it onto a real form, and offers exactly one submit control", () => {
    const html = compose({}, CONNECTED);
    expect(html).toContain("<form");
    expect(html).toContain("React form unexpectedly submitted");
    expect(compose({}, CONNECTED, null)).not.toContain("React form unexpectedly submitted");
    const send = controlTag(html, "composer-send");
    expect(send).toContain('type="submit"');
    expect(send).not.toContain('disabled=""');
    const submits = [...html.matchAll(/<button[^>]*type="submit"[^>]*>/g)].filter((m) =>
      m[0].includes('data-testid="composer-send"'),
    );
    expect(submits).toHaveLength(1);
  });
  it("C. submits exactly the practitioner's four current selections", () => {
    const html = compose(
      { serviceId: "svc-1", windowDays: 14, allowedWeekdays: [1, 3] },
      CONNECTED,
    );
    expect(submissionOf(html)).toEqual({
      entryId: ENTRY_ID,
      serviceId: "svc-1",
      windowDays: 14,
      allowedWeekdays: [1, 3],
      beyondEstimate: false,
    });
  });
  it("D. changing ANY of the four changes what would be submitted", () => {
    const base = submissionOf(compose({ serviceId: "svc-1" }, CONNECTED));
    const service = submissionOf(compose({ serviceId: "svc-2" }, CONNECTED));
    expect(service.serviceId).toBe("svc-2");
    expect(service.serviceId).not.toBe(base.serviceId);
    const window = submissionOf(compose({ serviceId: "svc-1", windowDays: 30 }, CONNECTED));
    expect(window.windowDays).toBe(30);
    expect(window.windowDays).not.toBe(base.windowDays);
    const days = submissionOf(
      compose({ serviceId: "svc-1", allowedWeekdays: [2, 4] }, CONNECTED),
    );
    expect(days.allowedWeekdays).toEqual([2, 4]);
    expect(days.allowedWeekdays).not.toEqual(base.allowedWeekdays);
    // THE EXPIRY LIMB IS GONE WITH THE FIELD. It asserted that a chosen window
    // travelled from the composer into the submission; there is no longer a
    // window to choose, and `invitation-window.test.ts` proves the submission
    // cannot carry one even when the form data supplies it.
  });
  it("D2. an off-preset value travels through the custom field", () => {
    const custom = compose({ serviceId: "svc-1", windowDays: 45 }, CONNECTED);
    expect(submissionOf(custom).windowDays).toBe(45);
    const preset = formDataFrom(compose({ serviceId: "svc-1", windowDays: 14 }, CONNECTED));
    preset.set(COMPOSER_FIELD_NAMES.windowDaysCustom, "999");
    const parsed = inviteSubmissionFromFormData(preset);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.submission.windowDays).toBe(14);
  });
  it("F. no binding and no capability each disable the send on their own", () => {
    expect(controlTag(compose({}, CONNECTED, null), "composer-send")).toContain('disabled=""');
    expect(controlTag(compose({}, null, NOOP_ACTION), "composer-send")).toContain('disabled=""');
    expect(controlTag(compose({}, CONNECTED, NOOP_ACTION), "composer-send")).not.toContain(
      'disabled=""',
    );
  });
  it("G. the browser cannot supply authority, only intent", () => {
    const html = compose({}, CONNECTED);
    const names = [...html.matchAll(/name="([^"]*)"/g)].map((m) => m[1]);
    for (const name of names) {
      expect(Object.values(COMPOSER_FIELD_NAMES), `${name} is not a contract field`).toContain(
        name,
      );
    }
    expect(names.length).toBeGreaterThan(3);
    for (const forbidden of [
      "studio_id", "studio", "actor_id", "actor", "role", "round_id", "round",
      "allowance", "claim_state", "claimed", "practitioner_id", "proof",
    ]) {
      expect(names, `${forbidden} is a browser-supplied authority field`).not.toContain(
        forbidden,
      );
    }
    const crafted = formDataFrom(html);
    for (const [key, value] of [
      ["studio_id", "other-studio"], ["actor_id", "someone-else"], ["role", "owner"],
      ["round_id", "round-9"], ["allowance", "999"], ["claim_state", "claimed"],
    ] as const) {
      crafted.set(key, value);
    }
    const craftedResult = inviteSubmissionFromFormData(crafted);
    expect(craftedResult.ok).toBe(true);
    if (craftedResult.ok) expect(craftedResult.submission).toEqual(submissionOf(html));
  });
  it("H. no Claim vocabulary reaches the practitioner", () => {
    const html = compose({}, CONNECTED);
    expect(html).not.toMatch(/\bclaim(ed|ing|s)?\b/i);
  });
  it("no visible control is inert", () => {
    const html = compose({}, CONNECTED);
    for (const tag of html.matchAll(/<button\b[^>]*>/g)) {
      const el = tag[0];
      expect(
        el.includes('type="submit"') || el.includes('disabled=""'),
        `inert control: ${el}`,
      ).toBe(true);
    }
    expect(controlTag(html, "composer-cancel")).toContain('disabled=""');
    const withCancel = composeWith({
      capabilities: CONNECTED,
      action: NOOP_ACTION,
      cancelAction: NOOP_ACTION,
    });
    expect(controlTag(withCancel, "composer-cancel")).not.toContain('disabled=""');
  });
});
const CONTEXT = {
  serviceIds: SERVICES.filter((svc) => isConsultationService(svc)).map((svc) => svc.id),
};
function interact(over: Partial<InviteDraft>, events: ReadonlyArray<ComposerEvent>): ComposerState {
  return events.reduce(composerReducer, initialComposerState(draft(over)));
}
function view(state: ComposerState, capabilities: AdapterCapabilities | null = CONNECTED) {
  return render(
    createElement(InviteComposerView, {
      entryId: ENTRY_ID,
      entryName: "Sarah",
      draft: draft({}),
      services: SERVICES,
      capabilities,
      action: NOOP_ACTION,
      state,
      dispatch: () => {},
    }),
  );
}
function answers(state: ComposerState, capabilities: AdapterCapabilities | null = CONNECTED) {
  const html = view(state, capabilities);
  const summaryMatch = /data-testid="composer-summary"[^>]*>([^<]*)</.exec(html);
  return {
    html,
    visibleSummary: summaryMatch?.[1] ?? null,
    sendDisabled: controlTag(html, "composer-send").includes('disabled=""'),
    validation: validateDraft(state.draft, CONTEXT),
    submitted: submissionOf(html),
  };
}
describe("one live draft drives everything", () => {
  it("1. SERVICE: changing it moves the confirmation AND the payload", () => {
    const before = answers(interact({ serviceId: "svc-1" }, []));
    const after = answers(
      interact({ serviceId: "svc-1" }, [{ type: "service", serviceId: "svc-2" }]),
    );
    expect(after.submitted.serviceId).toBe("svc-2");
    expect(after.visibleSummary).not.toBe(before.visibleSummary);
    expect(after.visibleSummary).toContain("Laser consultation");
  });
  it("2. WINDOW: 7 -> 30 changes the confirmation AND the payload together", () => {
    const state = interact({ serviceId: "svc-1" }, [{ type: "windowPreset", preset: 30 }]);
    const { visibleSummary, submitted } = answers(state);
    expect(submitted.windowDays).toBe(30);
    expect(visibleSummary).toContain("next 30 days");
    expect(visibleSummary).not.toContain("next 7 days");
  });
  it("3. CUSTOM WINDOW: selecting Custom activates the field and carries its value", () => {
    const state = interact({ serviceId: "svc-1" }, [
      { type: "windowPreset", preset: CUSTOM },
      { type: "windowCustom", days: 45 },
    ]);
    const { html, submitted, visibleSummary } = answers(state);
    expect(html).toContain('data-testid="composer-window-days"');
    expect(submitted.windowDays).toBe(45);
    expect(visibleSummary).toContain("45");
  });
  it("4. LEAVING CUSTOM: an invalid leftover cannot block a repaired draft", () => {
    const state = interact({ serviceId: "svc-1" }, [
      { type: "windowPreset", preset: CUSTOM },
      { type: "windowCustom", days: 9999 }, // out of range
      { type: "windowPreset", preset: 14 }, // ...then repaired by leaving Custom
    ]);
    const { html, sendDisabled, submitted, validation } = answers(state);
    expect(html).not.toContain('data-testid="composer-window-days"');
    expect(validation.ok).toBe(true);
    expect(sendDisabled).toBe(false);
    expect(submitted.windowDays).toBe(14);
  });
  it("5. WEEKDAYS: custom with nothing ticked is [] — never every day", () => {
    const state = interact({ serviceId: "svc-1" }, [{ type: "daysPreset", preset: "custom" }]);
    expect(state.draft.allowedWeekdays).toEqual([]);
    const { sendDisabled, submitted, validation, html } = answers(state);
    expect(submitted.allowedWeekdays).toEqual([]);
    expect(submitted.allowedWeekdays).not.toBeNull();
    expect(validation.ok).toBe(false);
    expect(sendDisabled).toBe(true);
    expect(html).toContain("Choose at least one day");
    const emptied = interact({ serviceId: "svc-1", allowedWeekdays: [1] }, [
      { type: "weekday", index: 1, checked: false },
    ]);
    expect(emptied.draft.allowedWeekdays).toEqual([]);
    expect(answers(emptied).submitted.allowedWeekdays).toEqual([]);
  });
  it("6. REPAIR: ticking Monday re-enables Send and submits Monday only", () => {
    const state = interact({ serviceId: "svc-1" }, [
      { type: "daysPreset", preset: "custom" },
      { type: "weekday", index: 1, checked: true },
    ]);
    const { sendDisabled, submitted, validation, visibleSummary } = answers(state);
    expect(validation.ok).toBe(true);
    expect(sendDisabled).toBe(false);
    expect(submitted.allowedWeekdays).toEqual([1]);
    expect(visibleSummary).toContain("Mon");
  });
  it("9. CONFIRMATION: visible scope and submitted scope agree for EVERY mutation", () => {
    const scripts: ReadonlyArray<ReadonlyArray<ComposerEvent>> = [
      [],
      [{ type: "service", serviceId: "svc-2" }],
      [{ type: "windowPreset", preset: 30 }],
      [{ type: "windowPreset", preset: CUSTOM }, { type: "windowCustom", days: 21 }],
      [{ type: "daysPreset", preset: "weekdays" }],
      [{ type: "daysPreset", preset: "weekends" }],
      [{ type: "daysPreset", preset: "custom" }, { type: "weekday", index: 3, checked: true }],
      [
        { type: "service", serviceId: "svc-2" },
        { type: "windowPreset", preset: 14 },
        { type: "daysPreset", preset: "custom" },
        { type: "weekday", index: 2, checked: true },
        { type: "weekday", index: 5, checked: true },
      ],
    ];
    for (const script of scripts) {
      const state = interact({ serviceId: "svc-1" }, script);
      const { visibleSummary, submitted, validation } = answers(state);
      expect(submitted.windowDays, JSON.stringify(script)).toBe(state.draft.windowDays);
      expect(submitted.serviceId, JSON.stringify(script)).toBe(state.draft.serviceId);
      expect(submitted.allowedWeekdays ?? null, JSON.stringify(script)).toEqual(
        state.draft.allowedWeekdays ?? null,
      );
      if (validation.ok) {
        const selected = SERVICES.find((svc) => svc.id === state.draft.serviceId) ?? null;
        expect(visibleSummary).toBe(
          `They will be able to book ${scopeSummary(state.draft, selected?.name ?? null)}.`,
        );
      }
    }
  });
  it("10. EXACTLY ONE submit control, and it is a real one", () => {
    const html = view(interact({ serviceId: "svc-1" }, []));
    expect(
      [...html.matchAll(/<button[^>]*data-testid="composer-send"[^>]*>/g)],
    ).toHaveLength(1);
    expect(controlTag(html, "composer-send")).toContain('type="submit"');
    expect(html).toContain("React form unexpectedly submitted");
  });
  it("capability authority still beats every interaction", () => {
    const state = interact({ serviceId: "svc-1" }, [{ type: "windowPreset", preset: 30 }]);
    expect(answers(state, null).sendDisabled).toBe(true);
    expect(sendState(state.draft, null, CONTEXT).disabled).toBe(true);
    expect(answers(state, CONNECTED).sendDisabled).toBe(false);
  });
});
describe("the composer resets when its target changes", () => {
  const props = (entryId: string, over: Partial<InviteDraft>) => ({
    entryId,
    entryName: "Sarah",
    draft: draft(over),
    services: SERVICES,
    capabilities: CONNECTED,
    action: NOOP_ACTION,
  });
  const keyOf = (p: ReturnType<typeof props>) =>
    (InviteComposer(p) as unknown as { key: string | null }).key;
  it("remounts SYNCHRONOUSLY (a key, not an effect) for a different entry, so no draft can cross between people", () => {
    const personA = props("entry-A", { serviceId: "svc-1", windowDays: 7 });
    const personB = props("entry-B", { serviceId: "svc-2", windowDays: 30 });
    expect(keyOf(personA)).not.toBe(keyOf(personB));
    expect(keyOf(personA)).toBe(composerIdentity("entry-A", personA.draft));
    const sameDraftA = props("entry-A", {});
    const sameDraftB = props("entry-B", {});
    expect(sameDraftA.draft).toEqual(sameDraftB.draft);
    expect(
      keyOf(sameDraftA),
      "two entries sharing a draft must still be different composers",
    ).not.toBe(keyOf(sameDraftB));
  });
  it("remounts when the SAME entry's authoritative draft is refreshed", () => {
    const before = props("entry-A", { serviceId: "svc-1", windowDays: 7 });
    const after = props("entry-A", { serviceId: "svc-1", windowDays: 30 });
    expect(keyOf(before)).not.toBe(keyOf(after));
    expect(initialComposerState(after.draft).draft.windowDays).toBe(30);
  });
  it("does NOT erase a half-finished composition for unrelated prop churn", () => {
    const base = props("entry-A", { serviceId: "svc-1" });
    expect(
      composerIdentity("entry-A", base.draft),
      "identity must not depend on services, capabilities or the action",
    ).toBe(composerIdentity("entry-A", draft({ serviceId: "svc-1" })));
  });
});
describe("an unreadable weekday preset can never mean every day", () => {
  const withPreset = (value: string | null) => {
    const formData = formDataFrom(compose({ serviceId: "svc-1" }, CONNECTED));
    if (value === null) formData.delete(COMPOSER_FIELD_NAMES.allowedDaysPreset);
    else formData.set(COMPOSER_FIELD_NAMES.allowedDaysPreset, value);
    return inviteSubmissionFromFormData(formData);
  };
  it("refuses a missing or unrecognised preset, however plausible", () => {
    for (const junk of [null, "garbage", "EVERY", "every ", "weekday", "all", "", "__proto__", "toString"]) {
      const result = withPreset(junk);
      expect(result.ok, `"${junk}" must not be accepted`).toBe(false);
      if (!result.ok) expect(result.reason).toBe("unrecognised_allowed_days_preset");
    }
  });
  it("custom with zero boxes is [] and invalid — not null, not refused", () => {
    const formData = formDataFrom(compose({ serviceId: "svc-1" }, CONNECTED));
    formData.set(COMPOSER_FIELD_NAMES.allowedDaysPreset, "custom");
    formData.delete(COMPOSER_FIELD_NAMES.allowedWeekdays);
    const result = inviteSubmissionFromFormData(formData);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.submission.allowedWeekdays).toEqual([]);
      expect(result.submission.allowedWeekdays).not.toBeNull();
      expect(
        validateDraft({ ...draft({ serviceId: "svc-1" }), allowedWeekdays: [] }, CONTEXT).ok,
      ).toBe(false);
    }
  });
  it("only the literal `every` maps to null; the recognised presets map to their canonical sets", () => {
    for (const [preset, expected] of [
      ["every", null],
      ["weekdays", [1, 2, 3, 4, 5]],
      ["weekends", [0, 6]],
    ] as const) {
      const result = withPreset(preset);
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.submission.allowedWeekdays).toEqual(expected);
    }
  });
});
describe("a stale service stays stale all the way to the payload", () => {
  const serviceValues = (html: string) =>
    formDataFrom(html).getAll(COMPOSER_FIELD_NAMES.serviceId);
  const fromDeleted = (serviceId: string | null) =>
    composerReducer(initialComposerState(draft({ serviceId: "svc-deleted" })), {
      type: "service",
      serviceId,
    });
  it("the harness itself obeys successful-control rules", () => {
    const disabledSelected =
      '<select name="s"><option value="dead" disabled selected="">Gone</option>' +
      '<option value="">Any</option></select>';
    expect(formDataFrom(disabledSelected).getAll("s")).toEqual([]);
    const enabledSelected =
      '<select name="s"><option value="a">A</option><option value="b" selected="">B</option></select>';
    expect(formDataFrom(enabledSelected).get("s")).toBe("b");
    const noneSelected =
      '<select name="s"><option value="x" disabled>X</option><option value="y">Y</option></select>';
    expect(formDataFrom(noneSelected).get("s")).toBe("y");
    expect(formDataFrom('<input type="hidden" name="h" value="v"/>').get("h")).toBe("v");
    expect(formDataFrom('<input name="d" value="v" disabled=""/>').getAll("d")).toEqual([]);
  });
  it("CASE A: a vanished service never masquerades as Any service and serializes as the stale id", () => {
    const html = compose({ serviceId: "svc-deleted" }, CONNECTED);
    expect(html).toContain('value="svc-deleted"');
    expect(html).toContain("Previously selected service is unavailable");
    expect(html).not.toMatch(/<option value=""[^>]*selected/);
    expect(html).toContain('data-testid="composer-error-service"');
    expect(validateDraft(draft({ serviceId: "svc-deleted" }), CONTEXT).ok).toBe(false);
    expect(controlTag(html, "composer-send")).toContain('disabled=""');
    expect(serviceValues(html)).toEqual(["svc-deleted"]);
    expect(submissionOf(html).serviceId).toBe("svc-deleted");
    expect(submissionOf(html).serviceId).not.toBeNull();
  });
  it("CASE B: returning to the prompt leaves nothing stale behind, WITHOUT becoming valid", () => {
    const repaired = fromDeleted(null);
    const html = view(repaired);
    expect(html).not.toContain("Previously selected service is unavailable");
    expect(html).not.toContain('data-testid="composer-service-stale"');
    expect(serviceValues(html)).toEqual([""]);
    expect(submissionOf(html).serviceId).toBeNull();
    const after = answers(repaired);
    expect(after.validation.ok).toBe(false);
    expect(after.sendDisabled).toBe(true);
  });
  it("CASE C: choosing a real service repairs it interactively, enables Send, and leaves nothing stale behind", () => {
    expect(answers(initialComposerState(draft({ serviceId: "svc-deleted" }))).sendDisabled).toBe(true);
    const repaired = fromDeleted("svc-2");
    const html = view(repaired);
    expect(html).not.toContain('data-testid="composer-service-stale"');
    expect(serviceValues(html)).toEqual(["svc-2"]);
    expect(submissionOf(html).serviceId).toBe("svc-2");
    expect(answers(repaired).visibleSummary).toContain("Laser consultation");
    expect(answers(repaired).validation.ok).toBe(true);
    expect(answers(repaired).sendDisabled).toBe(false);
  });
  it("never emits two service values, in any of the three states", () => {
    for (const state of [
      initialComposerState(draft({ serviceId: "svc-deleted" })),
      fromDeleted(null),
      fromDeleted("svc-1"),
    ]) {
      expect(serviceValues(view(state))).toHaveLength(1);
    }
  });
});
