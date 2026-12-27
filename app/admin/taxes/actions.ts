"use server";

import { revalidatePath } from "next/cache";
import { logAdminAction } from "@/lib/audit/admin-actions";
import { isAdmin } from "@/lib/admin";
import { todayInTz, utcInstantFromLocal } from "@/lib/booking/tz";
import { createClient } from "@/lib/supabase/server";
import { billingKeySet, billingRuns, EMAILED, emailOwnersIn, endTaxIn, isOver, readTaxRegistrationNow, startTaxIn, type TaxActor, type TaxChange } from "@/lib/subscriptions/tax-admin";
import { kindsOf, taxPlace } from "@/lib/subscriptions/tax-places";

export type TaxField = "place" | "kind" | "day" | "reason" | "name";
export type TaxFormResult = TaxChange | { status: "invalid"; field: TaxField; message: string };
type Common = { request: string; day: string; reason: string; name: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const REGISTRATION = /^taxreg_[A-Za-z0-9]+$/;
const REFUSED = { status: "refused", said: "Not authorized." } as const;
const OFF = { status: "off" } as const;
const invalid = (field: TaxField, message: string) => ({ status: "invalid", field, message }) as const;

async function operator(action: string): Promise<TaxActor | null> {
  const { data: { user } } = await (await createClient()).auth.getUser();
  if (user?.email && isAdmin(user)) return { userId: user.id, email: user.email };
  if (user) await logAdminAction({ actorUserId: user.id, actorRole: "refused", targetType: "tax_place", action, outcome: "blocked" });
  return null;
}

function common(input: Common, place: { name: string; zone: string }, needsDay: boolean) {
  const { day } = input;
  if (needsDay && day !== "now" && !(/^\d{4}-\d{2}-\d{2}$/.test(day) && day > todayInTz(place.zone))) {
    return invalid("day", "Choose a day after today, or choose now.");
  }
  const at = !needsDay || day === "now" ? ("now" as const) : Math.floor(utcInstantFromLocal(day, "00:00", place.zone).getTime() / 1000);
  if (Number.isNaN(at)) return invalid("day", "Choose a day after today, or choose now.");
  const reason = String(input.reason).trim();
  if (reason.length < 1 || reason.length > 200) return invalid("reason", "Write down why, in 200 characters at most.");
  if (String(input.name).trim() !== place.name) return invalid("name", "Type the name exactly as it is written.");
  return { at, reason };
}

export async function startTaxAction(input: Common & { place: string; kind: string }): Promise<TaxFormResult> {
  const actor = await operator("tax_collection_started");
  if (!actor) return REFUSED;
  if (!billingKeySet() || !UUID.test(input.request)) return { status: "unread" };
  if (!billingRuns()) return OFF;
  const place = taxPlace(input.place);
  if (!place) return invalid("place", "Choose a place.");
  const kinds = kindsOf(place);
  const kind = kinds.find((one) => one === input.kind) ?? null;
  if (kinds.length > 0 && !kind) return invalid("kind", "Choose the kind Hone is registered for.");
  const checked = common(input, place, true);
  if ("status" in checked) return checked;
  const result = await startTaxIn(place, kind, checked.at, { actor, request: input.request, reason: checked.reason });
  revalidatePath("/admin/taxes");
  return result;
}

export async function endTaxAction(input: Common & { registration: string; state: "active" | "coming" }): Promise<TaxFormResult> {
  const actor = await operator("tax_collection_ended");
  if (!actor) return REFUSED;
  if (!billingKeySet() || !UUID.test(input.request) || !REGISTRATION.test(input.registration)) return { status: "unread" };
  if (!billingRuns()) return OFF;
  const read = await readTaxRegistrationNow(input.registration).then((found) => ({ found }), () => null);
  if (!read) return { status: "unread" };
  const place = read.found?.place;
  if (!read.found || !place || isOver(read.found) || read.found.state !== input.state) return { status: "changed" };
  const checked = common(input, place, input.state === "active");
  if ("status" in checked) return checked;
  const result = await endTaxIn({ ...read.found, place }, checked.at, { actor, request: input.request, reason: checked.reason });
  revalidatePath("/admin/taxes");
  return result;
}

export async function emailOwnersAction(input: { request: string; place: string }): Promise<TaxChange> {
  const actor = await operator(EMAILED);
  if (!actor) return REFUSED;
  if (!billingKeySet() || !UUID.test(input.request)) return { status: "unread" };
  if (!billingRuns()) return OFF;
  const place = taxPlace(input.place);
  if (!place) return { status: "changed" };
  const result = await emailOwnersIn(place, { actor, request: input.request });
  revalidatePath("/admin/taxes");
  return result;
}
