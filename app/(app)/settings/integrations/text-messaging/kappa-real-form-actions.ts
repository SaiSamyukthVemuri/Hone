"use server";

import { cookies, headers } from "next/headers";
import { getStudioPaymentJurisdiction } from "@/lib/billing/payment-jurisdiction-server";
import { limitTokenRoute } from "@/lib/rate-limit/public";
import { openProfileForm, openTollFreeForm, readRealAccount, realFormState, type RealAccount, type RealFormRefusal, type RealFormSetup } from "@/lib/sms/kappa-real-form";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { verificationPath } from "./verification-document";

const COOKIE = "kappa_real_form";
const OPENINGS = 10;
type Kept = { draft: string | null; opened: Record<string, number> };

const REFUSED: Record<RealFormRefusal, string> = {
  no_answer: "Twilio did not answer. Nothing was opened.",
  sign_in_refused: "Twilio refused the account id and token. Check that they belong together.",
  not_this_account: "Twilio does not know this account id. Nothing was opened.",
  canadian_account: "Stopped: this is the Canadian account, or belongs to it. Nothing was opened.",
  trial_account: "Stopped: this is a trial account. Twilio opens its forms on paid accounts only.",
  not_active: "Stopped: this account is not active.",
  not_owned: "This account does not own that toll-free number.",
  already_decided: "Twilio already has a request for this. It can't be opened now.",
  form_refused: "Twilio did not open the form.",
};
const said = (out: { reason: RealFormRefusal; status?: number; code?: number }) =>
  out.status ? `${REFUSED[out.reason]} (Twilio's answer: ${out.status}${out.code ? `, code ${out.code}` : ""})` : REFUSED[out.reason];

const NOT_HERE = { ok: false, message: "This test is not set up for your studio." } as const;

// Security: the one named made-up US studio and its signed-in owner only; every action starts here.
async function setupForOwner(): Promise<{ ok: true; setup: RealFormSetup } | { ok: false; message: string }> {
  const state = realFormState();
  if (state.kind !== "ready") return NOT_HERE;
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") return { ok: false, message: "Only the studio owner can open Twilio's form." };
  if (studio.id !== state.setup.studioId) return NOT_HERE;
  const jurisdiction = await getStudioPaymentJurisdiction(studio.id);
  return jurisdiction.ok && jurisdiction.jurisdiction.country === "US" ? { ok: true, setup: state.setup } : NOT_HERE;
}

async function keptBefore(): Promise<Kept> {
  try {
    const kept = JSON.parse((await cookies()).get(COOKIE)?.value ?? "") as Partial<Kept> | null;
    return { draft: typeof kept?.draft === "string" ? kept.draft : null, opened: kept?.opened && typeof kept.opened === "object" ? kept.opened : {} };
  } catch {
    return { draft: null, opened: {} };
  }
}

export async function readRealAccountAction(): Promise<{ ok: true; account: RealAccount } | { ok: false; message: string }> {
  const allowed = await setupForOwner();
  if (!allowed.ok) return allowed;
  const out = await readRealAccount(allowed.setup);
  return out.ok ? out : { ok: false, message: said(out) };
}

export type OpenedRealForm = { ok: true; sessionId: string; sessionToken: string; left: number } | { ok: false; message: string };

export async function openRealFormAction(form: "profile" | { tollFreeNumber: string }): Promise<OpenedRealForm> {
  const allowed = await setupForOwner();
  if (!allowed.ok) return allowed;
  const { setup } = allowed;
  const phone = typeof form === "object" && form !== null && typeof form.tollFreeNumber === "string" ? form.tollFreeNumber : null;
  if (form !== "profile" && phone === null) return { ok: false, message: REFUSED.not_owned };
  const kept = await keptBefore();
  const key = phone ?? "profile";
  const before = Number(kept.opened[key]) || 0;
  // Constraint: Twilio allows 25 sessions for one profile draft and 50 for one number; this stops well before.
  if (before >= OPENINGS) return { ok: false, message: `This form was opened ${OPENINGS} times. Twilio limits how often, so it stays closed here.` };
  const limit = await limitTokenRoute({ routeClass: "sms_number_submit", token: setup.studioId, headers: await headers() });
  if (!limit.allowed) return { ok: false, message: "Opened often in a short time. Try again in ten minutes." };

  const out = phone === null ? await openProfileForm(setup, kept.draft) : await openTollFreeForm(setup, phone);
  if (!out.ok) return { ok: false, message: said(out) };
  const next: Kept = { draft: "customerId" in out && typeof out.customerId === "string" ? out.customerId : kept.draft, opened: { ...kept.opened, [key]: before + 1 } };
  (await cookies()).set(COOKIE, JSON.stringify(next), { httpOnly: true, secure: true, sameSite: "strict", path: verificationPath, maxAge: 30 * 24 * 60 * 60 });
  return { ok: true, sessionId: out.sessionId, sessionToken: out.sessionToken, left: OPENINGS - before - 1 };
}
