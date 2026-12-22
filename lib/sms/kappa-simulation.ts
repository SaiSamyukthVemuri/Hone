import { AsyncLocalStorage } from "node:async_hooks";
import crypto from "node:crypto";
import type { SendSmsResult } from "./twilio";

export type SimulatedCarrier = "accepts" | "unreachable";
export type SimulatedText = { to: string; from: string; body: string; messageSid: string; ledgerId: string | null };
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
export function simulatedSend(params: { to: string; from: string | null; body: string; statusCallbackUrl?: string | null }): SendSmsResult | null {
  const simulation = active.getStore();
  if (!onSyntheticKappa() || !simulation || !isSyntheticSender(params.from)) return null;
  if (simulation.carrier === "unreachable") return { ok: false, error: "twilio_unreachable", retryable: true, attempt: "refused" };
  const messageSid = simulatedMessageSid();
  const ledgerId = params.statusCallbackUrl ? new URL(params.statusCallbackUrl).searchParams.get("m") : null;
  simulation.texts.push({ to: params.to, from: params.from, body: params.body, messageSid, ledgerId });
  return { ok: true, messageSid };
}

// Security: a random key per process, never stored or shown, so only this server can sign a simulated webhook.
const webhookKey = crypto.randomBytes(32).toString("hex");

export function twilioWebhookKey(): string | undefined {
  return onSyntheticKappa() ? webhookKey : process.env.TWILIO_AUTH_TOKEN;
}

export function simulatedWebhookRequest(pathAndQuery: string, form: Record<string, string>): Request {
  if (!onSyntheticKappa()) throw new Error("Webhooks are simulated on synthetic Kappa only.");
  const url = `${(process.env.TWILIO_WEBHOOK_BASE_URL ?? WEBHOOK_ORIGIN).replace(/\/+$/, "")}${pathAndQuery}`;
  const payload = Object.keys(form).sort().reduce((signed, key) => signed + key + form[key], url);
  return new Request(url, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "x-twilio-signature": crypto.createHmac("sha1", webhookKey).update(payload).digest("base64"),
    },
    body: new URLSearchParams(form).toString(),
  });
}
