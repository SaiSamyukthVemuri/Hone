// A stand-in for the subscription tables, so the rehearsal runs in seconds with no database. It is a MODEL of the
// commands in supabase/migrations (0387 to 0526), not the proof: tests/db/subscription-lifecycle-rehearsal.db.test.ts runs
// the same table on the real ones and fails if the two disagree. A command it does not know throws.

import { randomUUID } from "node:crypto";
import type { Ending, Owner, RehearsalStore } from "./rehearsal";
import type { Plan } from "./scenarios";
import { POLICY_PUBLISHED_ON, PRIVACY_PUBLISHED_ON } from "@/lib/legal/policy-dates";
import { savedPolicy } from "../helpers/saved-policy";

type Args = Record<string, unknown>;
type Notice = {
  id: string; attempt: Attempt; invoice: string; kind: string; retryAt: number; lease: string | null;
  firstSendAt: number | null; hash: string | null; sentAt: number | null; former: string | null;
};
type Renewal = { attempt: Attempt; failedAt: number | null; paid: boolean; settledAt: number | null; former: string | null };
type Queued = { status: "pending" | "sending" | "sent"; key: string; token: string | null; payload: unknown };
type Attempt = {
  id: string; user: string; plan: Plan; email: string; created: number; state: "open" | "paid" | "expired"; session: string | null; url: string | null;
  generation: number; claimedAt: number | null; customer: string | null; subscription: string | null; studio: string | null;
  alertDue: number | null; changeId: string | null; changeTarget: string | null; confirmedChange: string | null; retryChangeAt: number | null; canceledAt: number | null;
  cancelAt: number | null; cancelStateAt: number | null; scheduleId: string | null; restartId: string | null; restartStartedAt: number | null;
};

const MINUTE = 60_000;
const GRACE = 168 * 60 * MINUTE;
const iso = (at: number | null) => (at === null ? null : new Date(at).toISOString());

export class MemoryStore implements RehearsalStore {
  readonly owners = new Map<string, Owner>();
  readonly attempts = new Map<string, Attempt>();
  readonly studios = new Map<string, { owner: string; created: number }>();
  readonly events = new Set<string>();
  readonly renewals = new Map<string, Renewal>();
  readonly notices: Notice[] = [];
  readonly welcomes = new Map<string, Queued>();
  readonly signupAlerts = new Map<string, Queued>();
  readonly opsAlerts = new Map<string, { event: string; attempt: unknown }>();

  /** What createAdminClient() returns while this store is in place. */
  readonly admin = {
    rpc: async (fn: string, args: Args = {}) => this.reply(() => this.command(fn, args)),
    from: (table: string) => ({
      ...savedPolicy().from(table),
      insert: async (row: { id?: string; event: string; safe_details: Args }) => {
        if (table !== "ops_alerts") throw new Error("the memory store has no table " + table);
        const id = row.id ?? randomUUID();
        if (this.opsAlerts.has(id)) return { error: { code: "23505" } };
        this.opsAlerts.set(id, { event: row.event, attempt: row.safe_details.attempt_id });
        return { error: null };
      },
    }),
  };

  async newOwner(): Promise<Owner> {
    const id = randomUUID();
    const owner = { id, email: "rehearsal-" + id + "@resend.dev" };
    this.owners.set(id, owner);
    return owner;
  }

  signedIn(owner: Owner) {
    return {
      rpc: async (fn: string, args: Args = {}) => this.reply(() => this.command(fn, { ...args, signedIn: owner.id })),
      receptionistSeats: async () => ({ data: [], error: null }),
    };
  }

  async passGracePeriod(owner: Owner): Promise<void> {
    for (const row of this.renewals.values()) if (row.attempt.user === owner.id && !row.paid && row.failedAt !== null) row.failedAt = Date.now() - GRACE - 24 * 60 * MINUTE;
  }

  async ending(owner: Owner): Promise<Ending> {
    const a = this.paidBy(owner.id);
    const { status } = this.status(a);
    return {
      studios: [...this.studios].filter(([, s]) => s.owner === owner.id).map(([id]) => id),
      plan: a.plan, status, newBookings: null,
      operatorAlerts: [...this.opsAlerts.values()].filter((alert) => this.attempts.get(String(alert.attempt))?.user === owner.id).map((alert) => alert.event),
    };
  }

  private reply(work: () => unknown) {
    return { data: work() ?? null, error: null };
  }

  private paidBy(user: string): Attempt {
    const found = [...this.attempts.values()].find((a) => a.user === user && a.state === "paid");
    if (!found) throw new Error("this owner has no paid studio");
    return found;
  }

  private byStudio(args: Args): Attempt | undefined {
    return [...this.attempts.values()].find((a) => a.state === "paid" && a.studio === args.p_studio && a.user === (args.signedIn ?? args.p_user));
  }

  protected command(fn: string, args: Args): unknown {
    const now = Date.now();
    const attempt = this.attempts.get(String(args.p_attempt));
    const mine = attempt && attempt.user === args.p_user ? attempt : undefined;
    switch (fn) {
      case "current_terms_version": return POLICY_PUBLISHED_ON;
      case "current_privacy_version": return PRIVACY_PUBLISHED_ON;
      case "my_pending_invitation": return { status: "no_invitation" };
      case "claim_hone_signup": {
        const user = String(args.p_user);
        if ([...this.studios.values()].some((s) => s.owner === user)) return { state: "ineligible" };
        let a = [...this.attempts.values()].find((x) => x.user === user && x.state !== "expired");
        if (!a) {
          a = {
            id: randomUUID(), user, plan: args.p_plan as Plan, email: this.owners.get(user)!.email, created: now, state: "open", session: null, url: null,
            generation: 0, claimedAt: null, customer: null, subscription: null, studio: null, alertDue: null, changeId: null, changeTarget: null, confirmedChange: null,
            retryChangeAt: null, canceledAt: null, cancelAt: null, cancelStateAt: null, scheduleId: null, restartId: null, restartStartedAt: null,
          };
          this.attempts.set(a.id, a);
        }
        return { id: a.id, state: a.state, plan: a.plan, country: args.p_country, email: a.email, created: Math.floor(a.created / 1000), session: a.session, url: a.url };
      }
      case "record_hone_checkout_consents":
        return mine?.plan === args.p_plan && (args.p_restart === null ? mine!.state === "open" : mine!.canceledAt !== null && mine!.restartId === args.p_restart);
      case "record_hone_plan_change_consent": {
        const a = [...this.attempts.values()].find((x) => x.changeId === args.p_change && x.changeTarget === args.p_plan && x.user === args.p_user && x.canceledAt === null);
        if (a) a.confirmedChange = a.changeId;
        return a !== undefined;
      }
      case "claim_hone_checkout_generation":
        if (!mine || mine.state !== "open" || mine.session || (mine.claimedAt !== null && mine.claimedAt >= now - 2 * MINUTE)) return null;
        mine.claimedAt = now;
        return ++mine.generation;
      case "release_hone_checkout_generation":
        if (!mine || mine.generation !== args.p_generation || mine.claimedAt === null) return false;
        mine.claimedAt = null;
        return true;
      case "bind_hone_checkout":
        if (!mine || mine.state !== "open" || (mine.session && mine.session !== args.p_session)) return false;
        Object.assign(mine, { session: args.p_session, url: args.p_url });
        return true;
      case "expire_hone_checkout":
        if (!mine || mine.state !== "open" || mine.session !== args.p_session) return false;
        Object.assign(mine, { state: "expired", url: null, claimedAt: null });
        return true;
      case "apply_hone_billing_invoice": return this.applyInvoice(mine, args);
      case "apply_hone_restart_invoice": return this.applyRestart(mine, args);
      case "record_hone_subscription_canceled":
      case "record_hone_subscription_ended": {
        if (!mine || !this.bound(mine, args)) return false;
        mine.canceledAt ??= now;
        if (mine.changeTarget === "cancel") Object.assign(mine, { changeTarget: null, retryChangeAt: null });
        if (args.p_reason === "payment_failed") this.owe(mine, mine.subscription!, "payment_canceled");
        return true;
      }
      case "record_hone_cancel_schedule":
        return mine !== undefined && this.bound(mine, args) && this.setSchedule(mine, args.p_cancel_at, args.p_event_at);
      case "read_hone_renewal_invoices_to_reconcile":
        return [...this.renewals].filter(([, r]) => r.attempt === attempt && r.former === null && (r.paid || r.failedAt !== null))
          .map(([invoice_id, r]) => ({ invoice_id, paid: r.paid }));
      case "my_hone_billing_status": {
        const a = this.byStudio(args);
        return a && this.status(a);
      }
      case "my_hone_solo_impact": return { version: "nobody else" };
      case "read_hone_billing_provider_ids": {
        const a = this.byStudio(args);
        return a && { customer: a.customer, subscription: a.subscription, invoice: this.owed(a)[0]?.[0] ?? null };
      }
      case "request_hone_subscription_change": return this.requestChange(this.byStudio(args), args);
      case "claim_hone_subscription_change": {
        const a = [...this.attempts.values()].find((x) => x.changeTarget && (args.p_id === null || x.changeId === args.p_id) && x.retryChangeAt! <= now);
        if (!a) return null;
        if (a.changeTarget!.startsWith("s") && a.confirmedChange !== a.changeId) throw new Error("a plan change without its saved consent");
        a.retryChangeAt = now + MINUTE;
        return { id: a.changeId, target: a.changeTarget, plan: a.plan, user: a.user, attempt: a.id, subscription: a.subscription, customer: a.customer };
      }
      case "finish_hone_subscription_change":
      case "finish_hone_cancel_change": {
        const a = [...this.attempts.values()].find((x) => x.changeTarget && x.changeId === args.p_id);
        if (!a) return false;
        if (args.p_applied && fn === "finish_hone_cancel_change") this.setSchedule(a, args.p_cancel_at, args.p_event_at);
        else if (args.p_applied) a.plan = a.changeTarget as Plan;
        Object.assign(a, { changeTarget: null, retryChangeAt: null });
        return true;
      }
      case "claim_hone_restart": {
        const a = this.byStudio(args);
        if (!a || a.canceledAt === null || a.changeTarget) return null;
        if (!a.restartId || (args.p_expired === a.restartId && a.restartStartedAt! + 2 * MINUTE <= now)) Object.assign(a, { restartId: randomUUID(), restartStartedAt: now });
        return { id: a.restartId, created: Math.floor(a.restartStartedAt! / 1000), attempt: a.id, customer: a.customer, plan: a.plan };
      }
      case "hone_taxes_announced": return [];
      case "hone_studios_of_purchases":
        return (args.p_attempts as string[]).flatMap((id) => (this.attempts.get(id)?.studio ? [{ attempt_id: id, studio_id: this.attempts.get(id)!.studio, studio_name: "Rehearsal studio" }] : []));
      case "hone_billing_invoice_known":
        return this.notices.some((n) => n.attempt === attempt && n.invoice === args.p_invoice && n.kind === "receipt") ||
          (args.p_failed === true && this.renewals.get(String(args.p_invoice))?.attempt === attempt && this.renewals.get(String(args.p_invoice))!.failedAt !== null);
      case "claim_hone_purchase_notice":
      case "claim_hone_subscription_notice": {
        const n = this.notices.find((x) => this.due(x) && this.owners.get(x.attempt.user)!.email === args.p_recipient && x.retryAt <= now &&
          (fn === "claim_hone_subscription_notice" || x.attempt === attempt));
        if (!n) return null;
        Object.assign(n, { lease: randomUUID(), retryAt: now + 5 * MINUTE });
        const a = n.attempt;
        return {
          id: n.id, lease: n.lease, kind: n.kind, invoice_id: n.invoice, customer_id: a.customer, subscription_id: n.former ?? a.subscription,
          recipient: args.p_recipient, timezone: "UTC", deadline: this.deadline(n), cancel_at: iso(a.cancelAt), plan: a.plan, studio_id: a.studio,
        };
      }
      case "authorize_hone_subscription_notice": {
        const n = this.notices.find((x) => x.id === args.p_id && x.lease === args.p_lease);
        if (!n || !this.due(n) || (n.kind !== "receipt" && this.deadline(n) !== args.p_deadline) || (n.hash !== null && n.hash !== args.p_hash)) return false;
        Object.assign(n, { hash: args.p_hash, firstSendAt: n.firstSendAt ?? now });
        return true;
      }
      case "finish_hone_subscription_notice": {
        const n = this.notices.find((x) => x.id === args.p_id && x.lease === args.p_lease && x.firstSendAt !== null && x.sentAt === null);
        if (!n) return false;
        Object.assign(n, { sentAt: now, lease: null });
        return true;
      }
      case "claim_hone_paid_signup_alert": {
        const a = [...this.attempts.values()].find((x) => x.alertDue !== null && x.alertDue <= now && (args.p_attempt === null || x.id === args.p_attempt));
        if (!a) return null;
        a.alertDue = now + 2 * MINUTE;
        return { attempt: a.id, studio: a.studio, plan: a.plan, created: iso(this.studios.get(a.studio!)!.created) };
      }
      case "finish_hone_paid_signup_alert":
        attempt!.alertDue = args.p_settled ? null : now + 5 * MINUTE;
        return true;
      case "claim_studio_signup_alert": {
        const row = this.take(this.signupAlerts.get(String(args.p_studio_id)));
        return row ? [{ studio_id: args.p_studio_id, attempt_id: row.token, delivery_key: row.key }] : [];
      }
      case "record_studio_signup_alert_result": return this.settle(this.signupAlerts.get(String(args.p_studio_id)), args.p_attempt_id, args.p_status === "sent");
      case "claim_studio_welcome_email": {
        const [studio, row] = [...this.welcomes].find(([id, w]) => w.status === "pending" && (args.p_studio === null || id === args.p_studio)) ?? [];
        if (!this.take(row)) return null;
        const a = [...this.attempts.values()].find((x) => x.studio === studio)!;
        return {
          studio, studio_name: "Rehearsal studio", plan: a.plan, source: "paid", recipient: a.email, owner_name: "Rehearsal owner", invited: false,
          delivery_key: row!.key, lease: row!.token,
        };
      }
      case "freeze_studio_welcome_email": return (this.welcomes.get(String(args.p_studio))!.payload ??= args.p_payload);
      case "finish_studio_welcome_email": return this.settle(this.welcomes.get(String(args.p_studio)), args.p_lease, args.p_sent === true);
      default: throw new Error("the memory store does not model " + fn);
    }
  }

  private take(row: Queued | undefined): Queued | null {
    if (row?.status !== "pending") return null;
    return Object.assign(row, { status: "sending", token: randomUUID() });
  }

  private settle(row: Queued | undefined, token: unknown, sent: boolean): boolean {
    if (row?.status !== "sending" || row.token !== token) return false;
    Object.assign(row, { status: sent ? "sent" : "pending", token: null });
    return true;
  }

  private bound(a: Attempt, args: Args): boolean {
    return a.state === "paid" && a.subscription === args.p_subscription && a.customer === args.p_customer;
  }

  private owe(a: Attempt, invoice: string, kind: string): void {
    if (this.notices.some((n) => n.attempt === a && n.invoice === invoice && n.kind === kind)) return;
    this.notices.push({
      id: randomUUID(), attempt: a, invoice, kind, retryAt: Date.now(), lease: null, firstSendAt: null, hash: null, sentAt: null, former: null,
    });
  }

  protected isNewEvent(event: unknown): boolean {
    if (this.events.has(String(event))) return false;
    this.events.add(String(event));
    return true;
  }

  private applyInvoice(a: Attempt | undefined, args: Args): string {
    const first = args.p_kind === "initial_paid";
    if (!a || a.state === "expired" || (first && a.state !== "paid" && a.plan !== args.p_plan) || (a.customer && a.customer !== args.p_customer) ||
        (a.subscription && a.subscription !== args.p_subscription)) return "refused";
    if (!first && a.state !== "paid") return "retry_after_initial";
    if (!this.isNewEvent(args.p_event)) return "duplicate";
    const invoice = String(args.p_invoice);
    if (first) {
      if (a.state === "paid") return "already_provisioned";
      this.provision(a, args);
      this.owe(a, invoice, "receipt");
      return "provisioned";
    }
    const row = this.renewals.get(invoice) ?? { attempt: a, failedAt: null, paid: false, settledAt: null, former: null };
    this.renewals.set(invoice, row);
    if (args.p_kind === "renewal_paid") {
      Object.assign(row, { paid: true, settledAt: row.settledAt ?? Date.now() });
      this.owe(a, invoice, "receipt");
    } else {
      row.failedAt = Math.min(row.failedAt ?? Infinity, Date.parse(String(args.p_event_at)));
      this.owe(a, invoice, "warning");
      this.owe(a, invoice, "paused");
    }
    return "recorded";
  }

  protected provision(a: Attempt, args: Args): void {
    const studio = randomUUID();
    this.studios.set(studio, { owner: a.user, created: Date.now() });
    Object.assign(a, { state: "paid", studio, customer: args.p_customer, subscription: args.p_subscription, url: null, alertDue: Date.now() });
    for (const queue of [this.welcomes, this.signupAlerts]) queue.set(studio, { status: "pending", key: randomUUID(), token: null, payload: null });
  }

  private applyRestart(a: Attempt | undefined, args: Args): string {
    if (!a || a.customer !== args.p_customer || a.state !== "paid") return "refused";
    if (a.subscription === args.p_subscription) return this.applyInvoice(a, args);
    if (a.canceledAt === null || !args.p_restart || a.restartId !== args.p_restart || a.plan !== args.p_plan) return "refused";
    if (args.p_kind !== "initial_paid") return "retry_after_initial";
    if (!this.isNewEvent(args.p_event)) return "duplicate";
    for (const r of this.renewals.values()) if (r.attempt === a) r.former ??= a.subscription;
    for (const n of this.notices) if (n.attempt === a) n.former ??= a.subscription;
    Object.assign(a, {
      subscription: args.p_subscription, canceledAt: null, changeId: randomUUID(), restartId: null, restartStartedAt: null,
      cancelAt: null, cancelStateAt: null, scheduleId: null,
    });
    this.owe(a, String(args.p_invoice), "receipt");
    return "restarted";
  }

  private setSchedule(a: Attempt, cancelAt: unknown, eventAt: unknown): boolean {
    const at = Date.parse(String(eventAt));
    if (a.canceledAt !== null || (a.cancelStateAt !== null && at < a.cancelStateAt)) return false;
    const starts = cancelAt !== null && a.cancelAt === null;
    if (starts) a.scheduleId = randomUUID();
    Object.assign(a, { cancelAt: cancelAt === null ? null : Date.parse(String(cancelAt)), cancelStateAt: at });
    if (a.changeTarget === (cancelAt === null ? "resume" : "cancel")) Object.assign(a, { changeTarget: null, retryChangeAt: null });
    if (starts) this.owe(a, a.scheduleId!, "cancel_scheduled");
    return true;
  }

  private requestChange(a: Attempt | undefined, args: Args): unknown {
    if (!a) return null;
    const target = String(args.p_target);
    if (a.canceledAt !== null) return { result: "canceled" };
    if (a.changeTarget === target) return { result: "pending", id: a.changeId };
    if (!a.changeTarget && target === "cancel" && a.cancelAt !== null) return { result: "scheduled" };
    if (!a.changeTarget && target === "resume" && (a.cancelAt === null || a.cancelAt <= Date.now())) return { result: "unchanged" };
    if (!a.changeTarget && target.startsWith("s") && a.cancelAt !== null) return { result: "cancel_scheduled" };
    if (a.changeId !== args.p_version || a.changeTarget) return { result: "stale" };
    if (target === a.plan) return { result: "unchanged" };
    if (target.startsWith("s") && this.owed(a).length > 0) return { result: "overdue" };
    Object.assign(a, { changeId: randomUUID(), changeTarget: target, retryChangeAt: Date.now() });
    return { result: "pending", id: a.changeId };
  }

  private owed(a: Attempt): [string, Renewal][] {
    return [...this.renewals].filter(([, r]) => r.attempt === a && r.former === null && !r.paid && r.failedAt !== null)
      .sort(([, x], [, y]) => x.failedAt! - y.failedAt!);
  }

  private status(a: Attempt) {
    const [owed] = this.owed(a);
    const deadline = owed ? owed[1].failedAt! + GRACE : null;
    const status: Ending["status"] = a.canceledAt !== null ? "canceled"
      : deadline !== null ? (Date.now() >= deadline ? "paused" : "past_due")
      : a.cancelAt !== null || a.changeTarget === "cancel" ? "canceling" : "active";
    return { plan: a.plan, change_id: a.changeId, pending: a.changeTarget, canceled_at: iso(a.canceledAt), cancel_at: iso(a.cancelAt), overdue: owed !== undefined, deadline: iso(deadline), status };
  }

  private deadline(n: Notice): string | null {
    if (n.kind === "cancel_scheduled") return iso(n.attempt.cancelAt);
    if (n.kind === "payment_canceled") return iso(n.attempt.canceledAt);
    const failedAt = this.renewals.get(n.invoice)?.failedAt ?? null;
    return failedAt === null ? null : iso(failedAt + GRACE);
  }

  private due(n: Notice): boolean {
    const a = n.attempt;
    if (n.sentAt !== null) return false;
    if (n.kind === "receipt") return true;
    if (n.former !== null) return false;
    if (n.kind === "cancel_scheduled") return a.canceledAt === null && a.cancelAt !== null && n.invoice === a.scheduleId;
    if (n.kind === "payment_canceled") return a.canceledAt !== null && n.invoice === a.subscription;
    const row = this.renewals.get(n.invoice)!;
    if (a.canceledAt !== null || row.paid || this.owed(a)[0]?.[0] !== n.invoice) return false;
    if ((n.kind === "paused") !== (Date.now() >= row.failedAt! + GRACE)) return false;
    return !this.notices.some((prior) => {
      const before = this.renewals.get(prior.invoice);
      return prior.attempt === a && prior.former === null && prior.kind === "paused" && prior.sentAt !== null && prior.invoice !== n.invoice &&
        before !== undefined && before.failedAt! <= row.failedAt! && (before.settledAt === null || before.settledAt >= row.failedAt! + GRACE);
    });
  }
}
