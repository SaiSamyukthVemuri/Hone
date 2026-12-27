import type Stripe from "stripe";

export type HeldSubscription = {
  id: string; status: string; customer: string; livemode: boolean; cancel_at: number | null; cancel_at_period_end: boolean;
  metadata: Record<string, string>; items: { current_period_end: number | null }[];
};
export type HeldBinding = { subscription: string; customer: string; live: boolean };
export type HeldOptions = { attempt: string; action: "bind" | "new_studio" | "release" | null; studio: string | null; actor: string | null; subscription?: string; reconcileOnly?: boolean };
export type HeldDeps = {
  live: boolean;
  resolve(args: { p_attempt: string; p_action: string; p_studio: string | null; p_actor: string }): Promise<string>;
  readReleasePayments(binding: HeldBinding): Promise<unknown>;
  recordCancellation(args: Record<string, unknown>): Promise<boolean>;
  recordSchedule(args: Record<string, unknown>): Promise<boolean>;
  retrieveSubscription(id: string): Promise<HeldSubscription>;
  findSubscription(attempt: string): Promise<HeldSubscription[]>;
  now(): string;
};
export type HeldResult = { outcome: string; reconcile: string | null; subscription?: string; exitCode: 0 | 1 | 2 };

export function scheduledEnd(sub: HeldSubscription): string | null;
export function resolveHeldSignup(opts: HeldOptions, deps: HeldDeps): Promise<HeldResult>;
export function readReleasePayments(stripe: Stripe, binding: HeldBinding): Promise<unknown[]>;
