import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  MAX_OPS_ALERT_RECIPIENTS,
  MAX_SIGNUP_ALERT_RECIPIENTS,
  SIGNUP_ALERT_RECIPIENTS_ENV,
  OPERATOR_ALERT_INTENTS,
  OPERATOR_ALERT_ROUTES,
  resolveOperatorAlertRoute,
  resolveOpsAlertRecipients,
} from "@/lib/platform-alerts/routing";

// HON-84: which operator inbox each alert intent goes to. Pure: the env is a plain object, nothing is sent.
// Only test domains (.test) appear here.

const LEADS = "LEAD_ALERT_RECIPIENTS";
const OPS = "OPS_ALERT_EMAILS";
const both = { [LEADS]: "growth@hone.test", [OPS]: "oncall@hone.test" };

describe("the HON-84 intent table", () => {
  it("names every HON-84 event, plus the critical ops alert that already emails", () => {
    expect([...OPERATOR_ALERT_INTENTS].sort()).toEqual(
      ["new_lead", "ops_critical", "owner_verified", "paid_studio_created", "provisioning_failed", "subscription_attention"].sort(),
    );
    for (const intent of OPERATOR_ALERT_INTENTS) expect(OPERATOR_ALERT_ROUTES[intent]).toBeDefined();
  });

  it("a new lead goes to the lead list only", () => {
    expect(resolveOperatorAlertRoute("new_lead", both)).toEqual({ ok: true, list: "leads", recipients: ["growth@hone.test"], dropped: 0 });
  });

  it("a critical ops alert and a provisioning failure go to the ops list only", () => {
    for (const intent of ["ops_critical", "provisioning_failed"] as const) {
      expect(resolveOperatorAlertRoute(intent, both)).toEqual({ ok: true, list: "ops", recipients: ["oncall@hone.test"], dropped: 0 });
    }
  });

  it("subscription attention is not routed until HON-70 produces it, whatever is configured", () => {
    expect(OPERATOR_ALERT_ROUTES.subscription_attention).toEqual({ list: null, awaiting: "HON-70" });
    expect(resolveOperatorAlertRoute("subscription_attention", { ...both, [SIGNUPS]: "founder@hone.test" })).toEqual({
      ok: false,
      code: "intent_not_routed",
    });
  });
});

// HON-84 (5 Dec): exactly ONE signup email per new studio. Both intents that announce a new studio (an invited owner's account
// becoming active, a paid signup's studio being created) go to ONE fail-closed list, and the per-studio record in 0413 lets only
// one of them send for any studio (lib/platform-alerts/signup-alert.ts).
const SIGNUPS = "SIGNUP_ALERT_RECIPIENTS";
const SIGNUP_INTENTS = ["owner_verified", "paid_studio_created"] as const;

describe("the signup list", () => {
  it("owner_verified and paid_studio_created go to SIGNUP_ALERT_RECIPIENTS only, never to the lead or ops list", () => {
    expect(SIGNUP_ALERT_RECIPIENTS_ENV).toBe(SIGNUPS);
    for (const intent of SIGNUP_INTENTS) {
      expect(OPERATOR_ALERT_ROUTES[intent]).toEqual({ list: "signups" });
      expect(resolveOperatorAlertRoute(intent, { ...both, [SIGNUPS]: " Founder@Hone.test " })).toEqual({
        ok: true,
        list: "signups",
        recipients: ["founder@hone.test"],
        dropped: 0,
      });
      expect(resolveOperatorAlertRoute(intent, both)).toEqual({ ok: false, code: "recipient_not_configured" });
    }
  });

  it("no other intent reads the signup list, and no signup intent reads another list", () => {
    for (const intent of OPERATOR_ALERT_INTENTS) {
      const announcesStudio = (SIGNUP_INTENTS as readonly string[]).includes(intent);
      expect(OPERATOR_ALERT_ROUTES[intent].list === "signups", intent).toBe(announcesStudio);
    }
  });

  it("is fail-closed like the lead list: one bad entry, an empty piece or a list over the cap refuses the whole list", () => {
    for (const raw of ["founder@hone.test, Not An Address", "founder@hone.test,,b@hone.test", "Founder <founder@hone.test>"]) {
      expect(resolveOperatorAlertRoute("owner_verified", { [SIGNUPS]: raw }), raw).toEqual({ ok: false, code: "recipient_not_allowlisted" });
    }
    expect(MAX_SIGNUP_ALERT_RECIPIENTS).toBe(5);
    const list = (n: number) => Array.from({ length: n }, (_, i) => `r${i}@hone.test`).join(",");
    expect(resolveOperatorAlertRoute("owner_verified", { [SIGNUPS]: list(5) })).toMatchObject({ ok: true });
    expect(resolveOperatorAlertRoute("owner_verified", { [SIGNUPS]: list(6) })).toEqual({ ok: false, code: "recipient_not_allowlisted" });
    for (const raw of ["", "   "]) {
      expect(resolveOperatorAlertRoute("owner_verified", { [SIGNUPS]: raw })).toEqual({ ok: false, code: "recipient_not_configured" });
    }
  });

  it("an unset list never falls back to the other list", () => {
    expect(resolveOperatorAlertRoute("new_lead", { [OPS]: "oncall@hone.test" })).toEqual({ ok: false, code: "recipient_not_configured" });
    expect(resolveOperatorAlertRoute("ops_critical", { [LEADS]: "growth@hone.test" })).toEqual({ ok: false, code: "recipient_not_configured" });
  });

  it("the lead list keeps its fail-closed rule: one bad entry refuses the whole list", () => {
    expect(resolveOperatorAlertRoute("new_lead", { [LEADS]: "growth@hone.test, Not An Address" })).toEqual({
      ok: false,
      code: "recipient_not_allowlisted",
    });
  });
});

describe("the ops list keeps every valid entry (a bad entry must not silence critical alerts)", () => {
  it("lower-cases, trims and de-duplicates", () => {
    expect(resolveOpsAlertRecipients(" OnCall@Hone.test , oncall@hone.test,backup@hone.test ")).toEqual({
      recipients: ["oncall@hone.test", "backup@hone.test"],
      dropped: 0,
    });
  });

  it("drops and counts an invalid entry, a display name, header syntax and an empty piece, and keeps the rest", () => {
    const raw = "oncall@hone.test, Ops <ops@hone.test>, a@hone.test\r\nBcc: x@hone.test, ,not-an-address";
    expect(resolveOpsAlertRecipients(raw)).toEqual({ recipients: ["oncall@hone.test"], dropped: 4 });
  });

  it(`keeps the first ${MAX_OPS_ALERT_RECIPIENTS} addresses and counts the rest as dropped`, () => {
    const many = Array.from({ length: MAX_OPS_ALERT_RECIPIENTS + 3 }, (_, i) => `op${i}@hone.test`);
    const r = resolveOpsAlertRecipients(many.join(","));
    expect(r.recipients).toEqual(many.slice(0, MAX_OPS_ALERT_RECIPIENTS));
    expect(r.dropped).toBe(3);
  });

  it("unset or blank is not configured; nothing valid is refused", () => {
    expect(resolveOpsAlertRecipients(undefined)).toEqual({ recipients: [], dropped: 0 });
    expect(resolveOperatorAlertRoute("ops_critical", { [OPS]: "  " })).toEqual({ ok: false, code: "recipient_not_configured" });
    expect(resolveOperatorAlertRoute("ops_critical", { [OPS]: "nope, also nope" })).toEqual({ ok: false, code: "recipient_not_allowlisted" });
  });

  it("reports what it dropped alongside a usable route", () => {
    expect(resolveOperatorAlertRoute("ops_critical", { [OPS]: "oncall@hone.test,bad" })).toEqual({
      ok: true,
      list: "ops",
      recipients: ["oncall@hone.test"],
      dropped: 1,
    });
  });
});

describe("no alert recursion", () => {
  it("the routing module never imports the ops alert writer (lib/ops/alert-email.ts imports it)", () => {
    const src = readFileSync(path.resolve(__dirname, "../../../lib/platform-alerts/routing.ts"), "utf8");
    expect(src).not.toMatch(/from "@\/lib\/ops\/alerts"/);
  });
});
