// Golden path: billing. The spec is tests/golden/models/billing.model.ts.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { latestCheckValues, latestSqlFunction } from "../../scripts/golden-paths.mjs";
import { isChargeReasonAllowedInLive } from "../../lib/billing/live-charge-reason-allowlist";
import { check, mutate } from "./machine";
import {
  ACTIVE_STATUSES,
  CLAIMABLE_REASONS,
  CODE_EDGES,
  FEE_REASONS,
  STATUSES,
  UNREACHABLE_BY_IDENTITY,
  billingModel as model,
  indexAccepts,
  liveAllowed,
  makeBillingModel,
  prepare,
  reconcile,
  set,
  statusesOf,
  type World,
} from "./models/billing.model";

// One exhaustive run feeds every assertion below that needs the full space.
const full = check(model, { statusOf: statusesOf });

// Every migration read once, comments stripped (the per-call scans of the registry helpers cost ~70 ms each).
const MIGRATIONS = "supabase/migrations";
const strip = (sql: string) => sql.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
const SQL = readdirSync(MIGRATIONS)
  .filter((x) => /^\d{4}_.+\.sql$/.test(x))
  .sort()
  .map((file) => ({ file, sql: strip(readFileSync(path.join(MIGRATIONS, file), "utf8")) }));
/** The latest `create unique index <name> ... ;` across migrations. */
function latestUniqueIndex(name: string) {
  let found: { file: string; text: string } | null = null;
  for (const { file, sql } of SQL) for (const m of sql.matchAll(new RegExp(`create\\s+unique\\s+index\\s+(?:if\\s+not\\s+exists\\s+)?${name}\\b([\\s\\S]*?);`, "gi"))) found = { file, text: m[1] };
  return found;
}
/** latestSqlFunction over the cached migrations: same rule (the last create ... as $tag$ ... $tag$). Pinned equal below. */
function fnText(name: string): string {
  let found: string | null = null;
  for (const { sql } of SQL) {
    for (const m of sql.matchAll(new RegExp(`create\\s+(?:or\\s+replace\\s+)?function\\s+public\\.${name}\\s*\\(`, "gi"))) {
      const rest = sql.slice(m.index);
      const tag = /\bas\s+(\$\w*\$)/i.exec(rest);
      if (!tag) continue;
      const end = rest.indexOf(tag[1], tag.index + tag[0].length);
      if (end >= 0) found = rest.slice(0, end + tag[1].length);
    }
  }
  expect(found, `sql function ${name}`).not.toBeNull();
  return found!;
}
/** A top-level TS function's source, from its declaration to the closing brace at column 0. */
function tsFunction(file: string, name: string): string {
  const src = readFileSync(file, "utf8");
  const a = src.search(new RegExp(`^(?:export\\s+)?async\\s+function\\s+${name}\\s*\\(`, "m"));
  expect(a, `${file}#${name}`).toBeGreaterThanOrEqual(0);
  const b = src.indexOf("\n}\n", a);
  expect(b, `${file}#${name} end`).toBeGreaterThan(a);
  return src.slice(a, b + 2);
}
const quoted = (s: string) => [...s.matchAll(/'([^']*)'/g)].map((m) => m[1]).sort();

/** "from->to" for every UPDATE of payment_charge_attempts that sets status, from its SET target and WHERE source. */
function sqlStatusEdges(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/update\s+public\.payment_charge_attempts\b([\s\S]*?);/gi)) {
    const [setPart, wherePart = ""] = m[1].split(/\bwhere\b/i);
    const to = /(?<![\w.])status\s*=\s*'(\w+)'/i.exec(setPart)?.[1];
    if (!to) continue;
    const from = /(?<!\w)(?:\w+\.)?status\s*(?:=\s*'(\w+)'|in\s*\(([^)]*)\))/i.exec(wherePart);
    expect(from, `status write to ${to} has no status guard`).not.toBeNull();
    for (const f of from![1] ? [from![1]] : quoted(from![2])) out.push(`${f}->${to}`);
  }
  return out;
}
function tsStatusEdges(text: string): string[] {
  return [...text.matchAll(/\.update\(\{\s*status:\s*"(\w+)"[\s\S]*?\.eq\("status",\s*"(\w+)"\)/g)].map((m) => `${m[2]}->${m[1]}`);
}

describe("billing spec: every reachable state", () => {
  it("holds every invariant and every action can fire", () => {
    expect(full.violation, full.violation?.trace.join("\n")).toBeNull();
    expect([...full.fired].sort()).toEqual(model.actions.map((a) => a.name).sort());
    expect(full.states).toBeGreaterThan(5000);
  });
});

describe("billing spec is tied to the real code", () => {
  it("status domain equals payment_charge_attempts_status_check", () => {
    expect(latestCheckValues({ constraint: "payment_charge_attempts_status_check", table: "payment_charge_attempts", column: "status" })?.values).toEqual([...STATUSES].sort());
  });

  it("the cached function reader agrees with the registry's latestSqlFunction", () => {
    expect(fnText("claim_session_payment_charge_attempt")).toBe(latestSqlFunction("claim_session_payment_charge_attempt")!.text);
  });

  it("the code's status edges equal CODE_EDGES, and the model reaches exactly those the identity binding leaves reachable", () => {
    const sqlWriters = ["claim_session_payment_charge_attempt", "reconcile_card_payment_succeeded", "reconcile_bound_payment_event", "retire_ready_card_attempts", "cancel_split_card_attempt"];
    const tsWriters: [string, string][] = [
      ["lib/billing/session-payment-charge.ts", "writeSucceededOutcome"],
      ["lib/billing/session-payment-charge.ts", "writeFailedOutcome"],
      ["app/(app)/calendar/[id]/manual-fee-actions.ts", "cancelManualFeeChargeAttemptAction"],
    ];
    const edges = new Set<string>();
    for (const name of sqlWriters) {
      const e = sqlStatusEdges(fnText(name));
      expect(e.length, name).toBeGreaterThan(0);
      e.forEach((x) => edges.add(x));
    }
    for (const [file, name] of tsWriters) {
      const e = tsStatusEdges(tsFunction(file, name));
      expect(e.length, `${file}#${name}`).toBeGreaterThan(0);
      e.forEach((x) => edges.add(x));
    }
    expect([...edges].sort()).toEqual([...CODE_EDGES].sort());
    expect([...full.edges].sort()).toEqual(CODE_EDGES.filter((e) => !UNREACHABLE_BY_IDENTITY.includes(e)).sort());
  });

  it("no code writes 'blocked' (the model has no action for it)", () => {
    for (const { file, sql } of SQL) {
      for (const m of sql.matchAll(/(?:update|insert\s+into)\s+public\.payment_charge_attempts\b[\s\S]*?;/gi)) expect(m[0], file).not.toMatch(/'blocked'/);
    }
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((n) => {
        const p = path.join(dir, n);
        return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(n) ? [p] : [];
      });
    const writers = [...walk("lib"), ...walk("app")].filter((p) => {
      const src = readFileSync(p, "utf8");
      return src.includes("payment_charge_attempts") && /\.(update|insert)\(\{[^}]*\bstatus:\s*"blocked"/.test(src);
    });
    expect(writers).toEqual([]);
  });

  it("one active session payment per (session, mode), legacy rows only: the index the model's prepare guard is", () => {
    const idx = latestUniqueIndex("payment_charge_attempts_active_session_payment_uniq")!;
    expect(idx.text).toMatch(/\(\s*session_id\s*,\s*stripe_livemode\s*\)/);
    expect(idx.text).toMatch(/charge_reason\s*=\s*'session_payment'/);
    expect(quoted(/status\s+in\s*\(([^)]*)\)/.exec(idx.text)![1])).toEqual([...ACTIVE_STATUSES].sort());
    // split-bill attempts are out of the model's scope: if this clause goes, the scope note in the model is wrong
    expect(idx.text).toMatch(/visit_bill_id\s+is\s+null/);
  });

  it("one active-or-collected manual fee per (appointment, mode) across both fee types", () => {
    const idx = latestUniqueIndex("payment_charge_attempts_one_fee_per_appointment_uniq")!;
    expect(idx.text).toMatch(/\(\s*appointment_id\s*,\s*stripe_livemode\s*\)/);
    expect(quoted(/charge_reason\s+in\s*\(([^)]*)\)/.exec(idx.text)![1])).toEqual([...FEE_REASONS].sort());
    expect(quoted(/status\s+in\s*\(([^)]*)\)/.exec(idx.text)![1])).toEqual([...ACTIVE_STATUSES].sort());
  });

  it("claim: reason allowlist, ready only, and a ready row bound to a PaymentIntent is refused", () => {
    const fn = fnText("claim_session_payment_charge_attempt");
    expect(quoted(/v_row\.charge_reason\s+not\s+in\s*\(([^)]*)\)/.exec(fn)![1])).toEqual([...CLAIMABLE_REASONS].sort());
    expect(fn).toMatch(/if\s+v_row\.status\s*<>\s*'ready'\s+then/);
    expect(fn).toMatch(/if\s+v_row\.stripe_payment_intent_id\s+is\s+not\s+null\s+then\s+return\s+query\s+select\s+'not_ready'/);
  });

  it("webhook reconcile binds the event to the row's PaymentIntent, mode and amount, and refund evidence to a succeeded row", () => {
    const fn = fnText("reconcile_bound_payment_event");
    expect(fn).toMatch(/nullif\(v_row\.stripe_payment_intent_id,''\)\s+is\s+null/);
    expect(fn).toMatch(/p_object->>'payment_intent_id'\s+is\s+distinct\s+from\s+v_row\.stripe_payment_intent_id/);
    expect(fn).toMatch(/p_livemode\s+is\s+distinct\s+from\s+v_row\.stripe_livemode/);
    expect(fn).toMatch(/p_object->>'amount_cents'\s+is\s+distinct\s+from\s+v_row\.amount_cents::text/);
    expect(fn).toMatch(/v_row\.status<>'succeeded'/);
    expect(fn).toMatch(/v_row\.refund_status='succeeded'\s+and\s+v_status\s+is\s+distinct\s+from\s+'succeeded'\s+then\s+v_result:='stale_observation'/);
    const succ = fnText("reconcile_card_payment_succeeded");
    expect(succ).toMatch(/if\s+v_row\.status\s*=\s*'succeeded'\s+then\s+return\s+query\s+select\s+'already_succeeded'/);
    expect(succ).toMatch(/if\s+v_row\.status\s+in\s*\(\s*'failed',\s*'cancelled',\s*'blocked'\s*\)\s+then\s+return\s+query\s+select\s+'terminal_mismatch'/);
  });

  it("a refund starts only from a succeeded row with no provider refund stamped", () => {
    const fn = tsFunction("lib/billing/payment-refund.ts", "refundPaymentChargeAttempt");
    const chain = /\.update\(\{\s*refund_status: "pending_stripe"[\s\S]*?\.select\(/.exec(fn)?.[0] ?? "";
    expect(chain).toMatch(/\.eq\("status", "succeeded"\)/);
    expect(chain).toMatch(/\.or\("refund_status\.is\.null,refund_status\.eq\.failed"\)/);
    expect(chain).toMatch(/\.is\("stripe_refund_status", null\)/);
  });

  describe("the LIVE prepare gate equals isChargeReasonAllowedInLive", () => {
    afterEach(() => vi.unstubAllEnvs());
    const STUDIO = "11111111-2222-4333-8444-555555555555";
    it.each([true, false])("no-show list names the studio: %s", (listed) => {
      vi.stubEnv("HONE_NO_SHOW_FEE_LIVE_STUDIO_IDS", listed ? STUDIO : "");
      // the late-cancellation list is ignored by the code today (see LIVE_POLICY): set it the other way to prove that
      vi.stubEnv("HONE_LATE_CANCEL_FEE_LIVE_STUDIO_IDS", listed ? "" : STUDIO);
      for (const reason of ["session_payment", "no_show_fee", "late_cancellation_fee", "manual_fee", "refund"]) {
        expect(isChargeReasonAllowedInLive(reason, STUDIO), reason).toBe(liveAllowed(reason, listed));
      }
    });
  });
});

describe("broken specs must fail: the checker catches each bug class", () => {
  const cases: [string, ReturnType<typeof mutate<World>>, string][] = [
    ["prepare ignores the active-session index", mutate(model, "prepare", (w) => prepare(w, liveAllowed, (x, reason, live) => reason === "session_payment" || indexAccepts(x, reason, live))), "OneActiveSessionPaymentPerMode"],
    ["the LIVE gate ignores the no-show allowlist", mutate(model, "prepare", (w) => prepare(w, () => true)), "LiveFeeOnlyWhenReleased"],
    ["claim ignores status = 'ready' and re-opens a cancelled attempt", mutate(model, "claim", (w) => w.attempts.flatMap((a, i) => (!a.pi && a.status !== "pending_stripe" && a.status !== "succeeded" ? [set(w, i, { status: "pending_stripe" })] : []))), "TerminalStaysTerminal"],
    [
      "a failure is written after the intent was sent, without Stripe's word: the slot frees and the visit is charged twice",
      mutate(model, "refusedBeforeIntent", (w) => w.attempts.flatMap((a, i) => (a.status === "pending_stripe" && a.stripe === null ? [set(w, i, { status: "failed" })] : []))),
      "NoDoubleCharge",
    ],
    ["a refund is started on an attempt that never succeeded", mutate(model, "requestRefund", (w) => w.attempts.flatMap((a, i) => (a.refund === "none" ? [set(w, i, { refund: "pending_stripe" })] : []))), "RefundOnlyOfSucceeded"],
    [
      "a replayed succeeded event records the capture again",
      makeBillingModel((w, i, ev) => (ev === "payment_intent.succeeded" && w.attempts[i].status === "succeeded" ? set(w, i, { captures: w.attempts[i].captures + 1 }) : reconcile(w, i, ev))),
      "ReconcileIdempotent",
    ],
    [
      "a late failed-refund observation overwrites a succeeded refund",
      makeBillingModel((w, i, ev) => (ev === "refund.failed" && w.attempts[i].status === "succeeded" ? set(w, i, { refund: "failed", providerRefund: "failed" }) : reconcile(w, i, ev))),
      "SucceededRefundIsFinal",
    ],
  ];
  it.each(cases)("%s", (_name, mutant, invariant) => {
    const r = check(mutant);
    expect(r.violation?.invariant).toBe(invariant);
  });
});
