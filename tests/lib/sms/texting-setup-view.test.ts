import { describe, expect, it } from "vitest";
import type { Correction } from "@/lib/sms/carrier-answer";
import type { PickerResume } from "@/lib/sms/sender-picker-copy";
import { SENDER_STATUSES, type SenderApproval } from "@/lib/sms/sender-status";
import type { SharedTextingState } from "@/lib/sms/shared-texting";
import type { TextingFacts } from "@/lib/sms/texting-overview";
import { summarizeRejections } from "@/lib/sms/toll-free-rejections";
import { textingSetupView, type SetupAbility, type TextingSetupView } from "@/lib/sms/texting-setup-view";

const OWN = "+16045550100";
const SHARED = "+16045550199";
const TOLL_FREE = "+18445550123";
const ON = { send_confirmation_sms: true };
const OPEN: SetupAbility = { ownNumberOpen: true, carrierFormOpen: true, resume: null };
const SHUT: SetupAbility = { ownNumberOpen: false, carrierFormOpen: false, resume: null };
const RESUME: PickerResume = { phoneNumber: TOLL_FREE, country: "US", areaCode: null, method: "saved" };
const CA_RESUME: PickerResume = { ...RESUME, phoneNumber: OWN, country: "CA" };
const unset = (over: Partial<TextingFacts> = {}): TextingFacts => ({
  country: "CA", sender: null, approval: "pending", carrierReason: null, shared: "not_open", route: { kind: "none" },
  pause: "not_paused", limit: null, delivery: "live", switches: ON, ...over,
});
const held = (phoneNumber: string, approval: SenderApproval, over: Partial<TextingFacts> = {}) =>
  unset({ country: phoneNumber === TOLL_FREE ? "US" : "CA", sender: { status: phoneNumber === TOLL_FREE ? "awaiting_verification" : "active", phoneNumber }, approval, ...over });

const APPROVALS: SenderApproval[] = ["approved", "pending", "not_filed", "needs_changes", "rejected", "suspended", "paused", "unknown"];
const SHARED_STATES: SharedTextingState[] = ["on", "off", "no_plan", "not_open", "paused", "studio_closed", "own_number", "not_canadian", "not_available", "unreadable"];
const SENDERS: TextingFacts["sender"][] = ["unreadable", null, ...SENDER_STATUSES.flatMap((status) => [{ status, phoneNumber: OWN }, { status, phoneNumber: TOLL_FREE }])];
const ROUTES: TextingFacts["route"][] = [{ kind: "own", phone: OWN }, { kind: "shared", phone: SHARED }, { kind: "none" }, { kind: "no_plan" }, { kind: "unreadable" }];

function* everyCombination(): Generator<[TextingFacts, SetupAbility]> {
  for (const sender of SENDERS) for (const approval of APPROVALS) for (const shared of SHARED_STATES) for (const route of ROUTES)
    for (const pause of ["paused", "not_paused", "unknown"] as const) for (const delivery of ["live", "held_on_this_site"] as const)
      for (const country of ["CA", "US", "missing", "read_failed"] as const) for (const ability of [OPEN, SHUT, { ...OPEN, resume: RESUME }, { ...OPEN, resume: CA_RESUME }])
        yield [{ sender, approval, shared, route, pause, delivery, country, switches: ON, carrierReason: null, limit: null }, ability];
}

const NOW = new Date("2026-12-22T12:00:00Z");
const refused = (correction: Correction): TextingSetupView => ({
  kind: "changes_needed",
  path: "toll_free",
  refusal: { correction, summary: summarizeRejections([30498], correction.kind !== "with_hone") },
});

describe("every combination of facts", () => {
  it("never offers a setup option that cannot be completed, and never calls texting on unless a confirmed number sends", () => {
    const wrong: unknown[] = [];
    for (const [facts, ability] of everyCombination()) {
      const view = textingSetupView(facts, ability);
      if (view.kind === "turn_on" && facts.shared !== "off") wrong.push([facts, view]);
      if (view.kind === "setup" && view.step === 1 && !(view.path === "toll_free" && ability.ownNumberOpen && facts.country === "US")) wrong.push([facts, view]);
      if (view.kind === "setup" && view.step === 3 && !ability.carrierFormOpen) wrong.push([facts, view]);
      const resumes = (view.kind === "setup" && view.step === 2) || (view.kind === "ready" && view.unfinished !== null);
      if (resumes && !(ability.resume === RESUME && facts.country === "US")) wrong.push([facts, view]);
      const confirmed = facts.pause === "not_paused" && facts.sender !== "unreadable"
        && ((facts.route.kind === "own" && facts.sender?.status === "active" && facts.sender.phoneNumber === OWN && facts.approval === "approved")
          || (facts.route.kind === "shared" && facts.shared === "on" && facts.country === "CA"));
      const on = view.kind === "ready" && view.texting !== "not_live";
      if (on !== (confirmed && facts.delivery !== "held_on_this_site")) wrong.push([facts, view]);
      if (on && (view.texting === "on") !== (facts.delivery === "live")) wrong.push([facts, view]);
    }
    expect(wrong.slice(0, 3)).toEqual([]);
  });
});

describe("what each studio sees", () => {
  it.each<[string, TextingFacts, SetupAbility, TextingSetupView]>([
    ["Canada, before Hone opens it: never a number of its own", unset(), OPEN, { kind: "closed", reason: "not_open" }],
    ["Canada, an existing studio: one button", unset({ shared: "off" }), OPEN, { kind: "turn_on" }],
    ["Canada, no running plan", unset({ shared: "no_plan" }), OPEN, { kind: "closed", reason: "no_plan" }],
    ["Canada, texting by itself", unset({ shared: "on", route: { kind: "shared", phone: SHARED } }), OPEN, { kind: "ready", texting: "on", number: { kind: "shared", phone: SHARED }, unfinished: null, ownNumber: null }],
    ["Canada, a limit reached on the shared number", unset({ shared: "on", limit: "day" }), OPEN, { kind: "ready", texting: "limit_day", number: null, unfinished: null, ownNumber: null }],
    ["Canada, already on the shared number and setup not open", unset({ shared: "on", route: { kind: "shared", phone: SHARED } }), SHUT,
      { kind: "ready", texting: "on", number: { kind: "shared", phone: SHARED }, unfinished: null, ownNumber: null }],
    ["Canada, shared number not installed", unset({ shared: "not_available" }), OPEN, { kind: "closed", reason: "not_open" }],
    ["Canada, nothing open", unset({ shared: "not_available" }), SHUT, { kind: "closed", reason: "not_open" }],
    ["United States", unset({ country: "US" }), OPEN, { kind: "setup", step: 1, path: "toll_free" }],
    ["United States, shut", unset({ country: "US" }), SHUT, { kind: "closed", reason: "not_open" }],
    ["no country", unset({ country: "missing" }), OPEN, { kind: "closed", reason: "country_missing" }],
    ["country unreadable", unset({ country: "read_failed", shared: "unreadable" }), OPEN, { kind: "stopped", reason: "unreadable", phone: null }],
    ...(["error", "provisioning", "awaiting_verification"] as const).map((status): [string, TextingFacts, SetupAbility, TextingSetupView] => [`a Canadian toll-free number left at ${status}`, unset({ sender: { status, phoneNumber: TOLL_FREE }, approval: "not_filed" }), OPEN, { kind: "closed", reason: "not_open" }]),
    ["own number waiting", held(OWN, "pending"), OPEN, { kind: "waiting", path: "dedicated" }],
    ["own number not filed by Hone yet", held(OWN, "not_filed"), OPEN, { kind: "waiting", path: "dedicated" }],
    ["toll-free form due", held(TOLL_FREE, "not_filed"), OPEN, { kind: "setup", step: 3 }],
    ["toll-free form shut", held(TOLL_FREE, "not_filed"), SHUT, { kind: "stopped", reason: "setup_failed", phone: TOLL_FREE }],
    ["toll-free waiting", held(TOLL_FREE, "pending"), OPEN, { kind: "waiting", path: "toll_free" }],
    ["toll-free refused, Twilio takes changes", held(TOLL_FREE, "needs_changes", { carrierReason: "Carrier codes: 30498. Correct by 2026-12-28T17:00:00.000Z." }), OPEN, refused({ kind: "open", by: "2026-12-28T17:00:00.000Z" })],
    ["toll-free refused, the seven days are over", held(TOLL_FREE, "rejected", { carrierReason: "Carrier codes: 30498. Correct by 2026-12-20T17:00:00.000Z." }), OPEN, refused({ kind: "late" })],
    ["toll-free refused for good", held(TOLL_FREE, "rejected", { carrierReason: "Carrier codes: 30498" }), OPEN, refused({ kind: "with_hone" })],
    ["toll-free refused, Hone's form shut", held(TOLL_FREE, "needs_changes", { carrierReason: "Carrier codes: 30498" }), SHUT, refused({ kind: "with_hone" })],
    ["own local number refused", held(OWN, "needs_changes"), OPEN,
      { kind: "changes_needed", path: "dedicated", refusal: { correction: { kind: "with_hone" }, summary: { reasons: [], guidance: [], codes: [], unexplained: true, honePages: false } } }],
    ["interrupted setup", unset({ country: "US", sender: { status: "error", phoneNumber: TOLL_FREE } }), { ...OPEN, resume: RESUME }, { kind: "setup", step: 2, path: "toll_free", resume: RESUME }],
    ["interrupted setup in Canada", unset({ sender: { status: "error", phoneNumber: TOLL_FREE } }), { ...OPEN, resume: { ...RESUME, country: "CA" } }, { kind: "closed", reason: "not_open" }],
    ["interrupted setup of a Canadian local number", unset({ sender: { status: "error", phoneNumber: OWN } }), { ...OPEN, resume: CA_RESUME }, { kind: "stopped", reason: "setup_failed", phone: OWN }],
    ["setup running", unset({ sender: { status: "provisioning", phoneNumber: null } }), OPEN, { kind: "stopped", reason: "setting_up", phone: null }],
    ["setup failed for good", unset({ sender: { status: "error", phoneNumber: OWN } }), OPEN, { kind: "stopped", reason: "setup_failed", phone: OWN }],
    ["a number being released offers nothing yet", unset({ sender: { status: "releasing", phoneNumber: OWN } }), OPEN, { kind: "stopped", reason: "setting_up", phone: null }],
    ["a released number starts again", unset({ country: "US", sender: { status: "released", phoneNumber: OWN } }), OPEN, { kind: "setup", step: 1, path: "toll_free" }],
    ["paused", held(OWN, "paused", { pause: "paused" }), OPEN, { kind: "stopped", reason: "paused", phone: OWN }],
    ["suspended", held(OWN, "suspended"), OPEN, { kind: "stopped", reason: "suspended", phone: OWN }],
    ["approved but not sending", held(OWN, "approved"), OPEN, { kind: "ready", texting: "not_live", number: { kind: "own", phone: OWN }, unfinished: null, ownNumber: null }],
    ["today's limit reached", held(TOLL_FREE, "approved", { limit: "day" }), OPEN, { kind: "ready", texting: "limit_day", number: { kind: "own", phone: TOLL_FREE }, unfinished: null, ownNumber: null }],
    ["this month's limit reached", held(TOLL_FREE, "approved", { limit: "month" }), OPEN, { kind: "ready", texting: "limit_month", number: { kind: "own", phone: TOLL_FREE }, unfinished: null, ownNumber: null }],
    ["shared number on, own setup unfinished", unset({ shared: "on", route: { kind: "shared", phone: SHARED }, sender: { status: "error", phoneNumber: OWN } }), { ...OPEN, resume: CA_RESUME },
      { kind: "ready", texting: "on", number: { kind: "shared", phone: SHARED }, unfinished: null, ownNumber: { state: "needs_changes", phone: OWN } }],
  ])("%s", (_name, facts, ability, view) => {
    expect(textingSetupView(facts, ability, NOW)).toEqual(view);
  });
});

describe("an own number while the shared number sends", () => {
  const sharing = (sender: TextingFacts["sender"], approval: SenderApproval = "pending") => unset({ shared: "on", route: { kind: "shared", phone: SHARED }, sender, approval });
  it.each<[string, TextingFacts, unknown]>([
    ["none", sharing(null), null],
    ["released", sharing({ status: "released", phoneNumber: OWN }), null],
    ["being set up", sharing({ status: "provisioning", phoneNumber: null }), { state: "setting_up", phone: null }],
    ["waiting for the carrier", sharing({ status: "active", phoneNumber: OWN }), { state: "waiting", phone: OWN }],
    ["waiting for Hone to file it", sharing({ status: "active", phoneNumber: OWN }, "not_filed"), { state: "waiting", phone: OWN }],
    ["refused", sharing({ status: "active", phoneNumber: OWN }, "rejected"), { state: "needs_changes", phone: OWN }],
    ["failed for good", sharing({ status: "error", phoneNumber: OWN }), { state: "needs_changes", phone: OWN }],
  ])("%s", (_name, facts, ownNumber) => {
    expect(textingSetupView(facts, OPEN)).toEqual({ kind: "ready", texting: "on", number: { kind: "shared", phone: SHARED }, unfinished: null, ownNumber });
  });
  it("a studio texting from its own number sees no such line", () => {
    expect(textingSetupView(held(OWN, "approved", { route: { kind: "own", phone: OWN } }), OPEN)).toMatchObject({ kind: "ready", texting: "on", ownNumber: null });
  });
});
