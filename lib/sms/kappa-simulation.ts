import { AsyncLocalStorage } from "node:async_hooks";
import crypto from "node:crypto";
import type { SendSmsResult } from "./twilio";
import type { TwilioAccount } from "./twilio-account";

export type SimulatedCarrier = "accepts" | "unreachable";
export type SimulatedText = { to: string; from: string; body: string; messageSid: string; ledgerId: string | null; account: TwilioAccount };
type Simulation = { carrier: SimulatedCarrier; texts: SimulatedText[] };

const active = new AsyncLocalStorage<Simulation>();
const SYNTHETIC_SENDER = /^\+1[2-9][0-9]{2}555[0-9]{4}$/;
const WEBHOOK_ORIGIN = "https://hone-staging-kappa.vercel.app";

// Security: synthetic Kappa only. The build-time flag is absent everywhere else, so production cannot simulate.
export function onSyntheticKappa(): boolean {
  return process.env.KAPPA_OWNER_ACCEPTANCE === "true";
}

// Security: a fictional 555 number for the shared sender; undefined on every other build.
export function syntheticSharedSender(): string | undefined {
  return onSyntheticKappa() ? "+14165550100" : undefined;
}

export function textSimulationActive(): boolean {
  return onSyntheticKappa() && active.getStore() !== undefined;
}

export async function simulateTexts<T>(carrier: SimulatedCarrier, run: () => Promise<T>): Promise<{ outcome: T; texts: SimulatedText[] }> {
  if (!onSyntheticKappa()) throw new Error("Texts are simulated on synthetic Kappa only.");
  const texts: SimulatedText[] = [];
  return { outcome: await active.run({ carrier, texts }, run), texts };
}

export function isSyntheticSender(phone: string | null): phone is string {
  return phone !== null && SYNTHETIC_SENDER.test(phone);
}

export function simulatedMessageSid(): string {
  return `SM${crypto.randomBytes(16).toString("hex")}`;
}

// Constraint: outside an explicit simulation this answers null, so every other Kappa send stays fenced.
export function simulatedSend(params: { to: string; from: string | null; body: string; statusCallbackUrl?: string | null; account: TwilioAccount }): SendSmsResult | null {
  const simulation = active.getStore();
  if (!onSyntheticKappa() || !simulation || !isSyntheticSender(params.from)) return null;
  if (simulation.carrier === "unreachable") return { ok: false, error: "twilio_unreachable", retryable: true, attempt: "refused" };
  const messageSid = simulatedMessageSid();
  const ledgerId = params.statusCallbackUrl ? new URL(params.statusCallbackUrl).searchParams.get("m") : null;
  simulation.texts.push({ to: params.to, from: params.from, body: params.body, messageSid, ledgerId, account: params.account });
  return { ok: true, messageSid };
}

export type SimulatedMissedText = { messageSid: string; from: string; to: string; body: string; sentAt: number };
const missed = new AsyncLocalStorage<readonly SimulatedMissedText[]>();

export async function simulateMissedTexts<T>(texts: readonly SimulatedMissedText[], run: () => Promise<T>): Promise<T> {
  if (!onSyntheticKappa()) throw new Error("Missed texts are simulated on synthetic Kappa only.");
  return missed.run(texts, run);
}

// Security: on synthetic Kappa this stands in for Twilio's list; undefined elsewhere, null outside a simulation.
export function simulatedMissedTexts(to: string): SimulatedMissedText[] | null | undefined {
  if (!onSyntheticKappa()) return undefined;
  return missed.getStore()?.filter((text) => text.to === to) ?? null;
}

export const SYNTHETIC_LEGACY_SID = `AC${"c".repeat(32)}`;
const PROCESS_SECRET = crypto.randomBytes(32);

// Security: a made-up signing key of this process for each account, never stored, shown or used to send.
export function syntheticKey(accountSid: string): string | null {
  return onSyntheticKappa() ? crypto.createHmac("sha256", PROCESS_SECRET).update(accountSid).digest("hex").slice(0, 32) : null;
}

export function simulatedWebhookRequest(account: TwilioAccount, pathAndQuery: string, message: Record<string, string>): Request {
  const accountSid = account.owner === "hone" ? account.accountSid : SYNTHETIC_LEGACY_SID;
  const authToken = syntheticKey(accountSid);
  if (!authToken) throw new Error("Webhooks are simulated on synthetic Kappa only.");
  const form = { ...message, AccountSid: accountSid };
  const url = `${(process.env.TWILIO_WEBHOOK_BASE_URL ?? WEBHOOK_ORIGIN).replace(/\/+$/, "")}${pathAndQuery}`;
  const payload = Object.keys(form).sort().reduce((signed, key) => signed + key + form[key as keyof typeof form], url);
  return new Request(url, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "x-twilio-signature": crypto.createHmac("sha1", authToken).update(payload).digest("base64"),
    },
    body: new URLSearchParams(form).toString(),
  });
}
