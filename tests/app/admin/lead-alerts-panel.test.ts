import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";

vi.mock("@/app/admin/actions", () => ({ retryLeadAlertAction: async () => undefined }));

import {
  FAILED_PAGE_SIZE,
  failedPageFrom,
  leadAlertRetryNoticeFrom,
  LeadAlertCell,
  LeadAlertsCard,
  loadLeadAlerts,
  type LeadAlertRow,
  type LeadAlertsView,
} from "@/app/admin/lead-alerts";
import type { LeadAlertConfigurationStatus } from "@/lib/platform-leads/alert-delivery";

const READY: LeadAlertConfigurationStatus = { state: "ready", maskedRecipients: ["o•••@h•••.example", "s•••@h•••.example"] };

const row = (i: number, over: Partial<LeadAlertRow> = {}): LeadAlertRow => ({
  id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
  lead_kind: "demo_request",
  demo_request_id: `10000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
  waitlist_id: null,
  status: "failed",
  send_generation: 3,
  attempt_count: 1,
  operator_received_at: null,
  last_provider_error: null,
  next_attempt_at: "2026-12-01T00:00:00Z",
  accepted_at: null,
  failed_at: "2026-12-01T00:00:00Z",
  last_error_code: "provider_rejected",
  last_error_at: "2026-12-01T00:00:00Z",
  created_at: "2026-12-01T00:00:00Z",
  ...over,
});

const view = (over: Partial<LeadAlertsView> = {}): LeadAlertsView => ({
  loadError: false,
  failedPage: 1,
  byDemoRequest: new Map(),
  byWaitlist: new Map(),
  counts: { pending: 0, sending: 0, accepted: 0, failed: 0 },
  failed: [],
  failedLeadNames: new Map(),
  ...over,
});

const card = (v: LeadAlertsView, config: LeadAlertConfigurationStatus = READY) =>
  renderToStaticMarkup(createElement(LeadAlertsCard, { config, view: v }));

describe("LeadAlertsCard: truthful status", () => {
  it("ready: names the masked operator recipients and says accepted is not delivery", () => {
    const html = card(view({ counts: { pending: 1, sending: 0, accepted: 7, failed: 0 } }));
    expect(html).toContain("o•••@h•••.example");
    expect(html).toContain("s•••@h•••.example");
    expect(html).toMatch(/does not\s+confirm that it reached the inbox/);
    expect(html).not.toContain("Retry");
  });

  it("blocked configuration: says Not sending and why, never On", () => {
    const html = card(view(), { state: "blocked", code: "recipient_not_configured" });
    expect(html).toContain("Not sending");
    expect(html).not.toMatch(/>On</);
    expect(html).toContain("LEAD_ALERT_RECIPIENTS");
  });

  it("a load error is said out loud, with no counts and no retry form", () => {
    const html = card(view({ loadError: true, counts: { pending: 0, sending: 0, accepted: 0, failed: 3 } }));
    expect(html).toContain("Alert status could not be loaded");
    expect(html).not.toContain('name="id"');
  });
});

describe("LeadAlertsCard: Retry", () => {
  it("a known-unsent failure gets a plain Retry, with no duplicate confirmation", () => {
    const a = row(1, { last_error_code: "provider_rejected" });
    const html = card(view({ counts: { pending: 0, sending: 0, accepted: 0, failed: 1 }, failed: [a] }));
    expect(html).toContain(">Retry<");
    expect(html).toContain(`value="${a.id}"`);
    expect(html).not.toContain("confirm_possible_duplicate");
    expect(html).toMatch(/<button(?=[^>]*name="decision")(?=[^>]*value="retry")/);
    expect(html).toContain('name="send_generation" value="3"');
  });

  it.each(["provider_timeout", "provider_unavailable", "provider_exception", "lease_expired"])(
    "an ambiguous failure (%s) warns of a possible duplicate and only then confirms",
    (code) => {
      const html = card(view({ counts: { pending: 0, sending: 0, accepted: 0, failed: 1 }, failed: [row(1, { last_error_code: code })] }));
      expect(html).toContain("may already have reached the operator inbox");
      expect(html).not.toContain("confirm_possible_duplicate");
      expect(html).toContain('value="received"');
      expect(html).toContain('value="verified_unsent"');
      expect(html).not.toContain('value="retry"');
      expect(html).not.toMatch(/<input[^>]*checked/);
      expect(html).toMatch(/type="radio"[^>]*required/);
      expect(html).not.toContain(">Retry<");
    },
  );

  it("an old refusal after another attempt or a key conflict still needs review", () => {
    for (const a of [row(1, { attempt_count: 2 }), row(2, { last_provider_error: "invalid_idempotent_request" })]) {
      const html = card(view({ counts: { pending: 0, sending: 0, accepted: 0, failed: 1 }, failed: [a] }));
      expect(html).toContain('value="received"');
      expect(html).not.toContain('value="retry"');
    }
  });

  it("an operator receipt is distinct from a provider-only acceptance", () => {
    const alert = row(1, { status: "accepted", operator_received_at: "2026-12-01T00:00:00Z" });
    const html = renderToStaticMarkup(createElement(LeadAlertCell, { alert, loadError: false }));
    expect(html).toContain("Receipt confirmed");
    expect(html).not.toContain("Inbox delivery is not confirmed");
  });

  it("each failed alert names its lead, so the operator can check the inbox for it", () => {
    const a = row(1);
    const b = row(2, { lead_kind: "early_access", demo_request_id: null, waitlist_id: "20000000-0000-4000-8000-000000000002" });
    const html = card(
      view({
        counts: { pending: 0, sending: 0, accepted: 0, failed: 2 },
        failed: [a, b],
        failedLeadNames: new Map([
          [a.id, "Ada Example"],
          [b.id, "lead@example.invalid"],
        ]),
      }),
    );
    expect(html).toContain("Demo request: Ada Example");
    expect(html).toContain("Early-access signup: lead@example.invalid");
  });

  it("record ids appear only as form values, never as visible text", () => {
    const a = row(1);
    const html = card(view({ counts: { pending: 0, sending: 0, accepted: 0, failed: 1 }, failed: [a] }));
    expect(html.split(a.id).length - 1).toBe(1);
    expect(html).not.toContain(a.demo_request_id!);
  });

  it("the failed list pages rather than truncating", () => {
    const failed = Array.from({ length: FAILED_PAGE_SIZE }, (_, i) => row(i));
    const html = card(view({ counts: { pending: 0, sending: 0, accepted: 0, failed: 23 }, failed }));
    expect(html.match(/name="id"/g)).toHaveLength(FAILED_PAGE_SIZE);
    expect(html).toContain("Showing 1–10 of 23");
    expect(html).toContain("leadAlertsFailedPage=2#lead-alerts");
    expect(failedPageFrom("3")).toBe(3);
    for (const bad of ["0", "-1", "x", undefined, "99999"]) expect(failedPageFrom(bad)).toBe(1);
  });
});

describe("LeadAlertCell", () => {
  it("shows the row's state, and Status unavailable on a load error", () => {
    expect(renderToStaticMarkup(createElement(LeadAlertCell, { alert: row(1, { status: "accepted", accepted_at: "2026-12-01T00:00:00Z", last_error_code: null }), loadError: false }))).toContain("Alert accepted");
    expect(renderToStaticMarkup(createElement(LeadAlertCell, { alert: undefined, loadError: false }))).toContain("No alert");
    expect(renderToStaticMarkup(createElement(LeadAlertCell, { alert: row(1), loadError: true }))).toContain("Status unavailable");
  });
});

type Result = { data?: unknown; error?: unknown; count?: number | null };
function fakeAdmin(handler: (table: string, ops: string[]) => Result) {
  return {
    from(table: string) {
      const ops: string[] = [];
      const q = {
        select: (cols: string, opts?: { head?: boolean }) => (ops.push(`select:${opts?.head ? "head" : cols}`), q),
        in: (c: string) => (ops.push(`in:${c}`), q),
        eq: (c: string, v: string) => (ops.push(`eq:${c}=${v}`), q),
        order: () => q,
        range: (a: number, b: number) => (ops.push(`range:${a}-${b}`), q),
        then: (res: (r: Result) => unknown, rej: (e: unknown) => unknown) =>
          Promise.resolve().then(() => handler(table, ops)).then(res, rej),
      };
      return q;
    },
  };
}

describe("loadLeadAlerts", () => {
  it("joins failed alerts to their lead's name or email, and pages the failed list", async () => {
    const failedDemo = row(1);
    const failedWait = row(2, { lead_kind: "early_access", demo_request_id: null, waitlist_id: "20000000-0000-4000-8000-000000000002" });
    const seen: string[][] = [];
    const admin = fakeAdmin((table, ops) => {
      seen.push([table, ...ops]);
      if (table === "demo_requests") return { data: [{ id: failedDemo.demo_request_id, name: "Ada Example" }], error: null };
      if (table === "waitlist") return { data: [{ id: failedWait.waitlist_id, email: "lead@example.invalid" }], error: null };
      if (ops.some((o) => o.startsWith("range:"))) return { data: [failedDemo, failedWait], error: null };
      if (ops.includes("select:head")) return { count: ops.includes("eq:status=failed") ? 2 : 0, error: null };
      return { data: [], error: null };
    });
    const v = await loadLeadAlerts(() => admin as never, [], [], 2);
    expect(v.loadError).toBe(false);
    expect(v.counts.failed).toBe(2);
    expect(v.failedLeadNames.get(failedDemo.id)).toBe("Ada Example");
    expect(v.failedLeadNames.get(failedWait.id)).toBe("lead@example.invalid");
    expect(seen.find((s) => s.some((o) => o.startsWith("range:")))).toContain(`range:${FAILED_PAGE_SIZE}-${2 * FAILED_PAGE_SIZE - 1}`);
  });

  it("a failed lead-name lookup is a load error too, never a nameless failed list", async () => {
    const admin = fakeAdmin((table, ops) => {
      if (table === "demo_requests") return { data: null, error: { code: "57014" } };
      if (ops.some((o) => o.startsWith("range:"))) return { data: [row(1)], error: null };
      if (ops.includes("select:head")) return { count: 1, error: null };
      return { data: [], error: null };
    });
    expect((await loadLeadAlerts(() => admin as never, [], [])).loadError).toBe(true);
  });

  it("any query error, or a client that cannot be built, is a load error, never all-clear", async () => {
    const broken = fakeAdmin(() => ({ data: null, error: { code: "42501" } }));
    expect((await loadLeadAlerts(() => broken as never, ["x"], ["y"])).loadError).toBe(true);
    expect(
      (await loadLeadAlerts(() => {
        throw new Error("no client");
      }, [], [])).loadError,
    ).toBe(true);
  });
});

describe("LeadAlertsCard: retry feedback and paging edges (HON-84 review P3)", () => {
  const failedView = view({ counts: { pending: 0, sending: 0, accepted: 0, failed: 1 }, failed: [row(1)] });
  it.each([
    ["requeued", "Retry queued"],
    ["not_failed", "this alert is no longer failed"],
    ["received", "Receipt confirmed"],
    ["stale_generation", "changed since"],
    ["possible_duplicate", "may already have reached the operator inbox"],
    ["not_found", "that alert no longer exists"],
    ["invalid_input", "the retry request was not valid"],
    ["refused", "the database refused the retry"],
  ])("notice %s renders its fixed sentence", (code, text) => {
    const notice = leadAlertRetryNoticeFrom(code);
    expect(notice).not.toBeNull();
    const html = renderToStaticMarkup(createElement(LeadAlertsCard, { config: READY, view: failedView, retryNotice: notice }));
    expect(html).toContain(text);
    expect(html).toContain('role="status"');
  });

  it("an unknown or crafted notice value shows nothing and is never echoed", () => {
    for (const raw of ["", "nope", "<b>owned</b>", ["requeued", "x"] as unknown as string, undefined]) {
      const notice = leadAlertRetryNoticeFrom(raw as string | string[] | undefined);
      if (Array.isArray(raw)) {
        expect(notice).toBe(leadAlertRetryNoticeFrom("requeued"));
        continue;
      }
      expect(notice).toBeNull();
      const html = renderToStaticMarkup(createElement(LeadAlertsCard, { config: READY, view: failedView, retryNotice: notice }));
      expect(html).not.toContain('role="status"');
      if (raw) expect(html).not.toContain(raw);
    }
  });

  it("a notice shows even when no failed alert is left (the last one was just requeued)", () => {
    const html = renderToStaticMarkup(createElement(LeadAlertsCard, { config: READY, view: view(), retryNotice: leadAlertRetryNoticeFrom("requeued") }));
    expect(html).toContain("Retry queued");
  });

  it("a page past the end says so and links back to the newest page, never 'Showing 0–40 of 3'", () => {
    const html = renderToStaticMarkup(
      createElement(LeadAlertsCard, {
        config: READY,
        view: view({ failedPage: 5, counts: { pending: 0, sending: 0, accepted: 0, failed: 3 }, failed: [] }),
      }),
    );
    expect(html).not.toMatch(/Showing 0/);
    expect(html).toContain("No failed alerts on this page.");
    expect(html).toContain('href="/admin/leads?leadAlertsFailedPage=1#lead-alerts"');
    expect(html).not.toContain("leadAlertsFailedPage=4");
  });
});
