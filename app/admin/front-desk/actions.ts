"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { isAdmin } from "@/lib/admin";
import {
  grantFrontDeskSeats, NOT_FOUND_NOTICE, otherStudiosListedNotice, REASON_MAX, REFUSED_NOTICE, revokeFrontDeskSeats, SEAT_SOURCES, setStudioFrontDesk,
  switchedOffNotice, UNKNOWN_NOTICE, type SeatSource,
} from "@/lib/rollouts/front-desk-admin";

// Platform-admin controls for the Front Desk: the per-studio switch and the receptionist seat grants (0390). EVERY action re-checks isAdmin (the
// layout is not the gate), takes the actor from the AUTHENTICATED SESSION and never from the form, and reads ONLY the named fields below. A reason is
// required, is stored on the grant only, and is never logged or echoed back. Nothing here creates a receptionist, an invitation or a client record.

export type FrontDeskActionResult = { ok: boolean; message: string };

// REFUSED = the database rejected it and rolled back. UNKNOWN = the answer did not come back and it may have committed. Never blurred.
const REFUSED = REFUSED_NOTICE;
const UNKNOWN = UNKNOWN_NOTICE;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Actor = { userId: string; email: string };
async function authorize(): Promise<{ actor: Actor } | { refusal: FrontDeskActionResult }> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user || !user.email || !isAdmin(user.email)) return { refusal: { ok: false, message: "Not authorized." } };
  return { actor: { userId: user.id, email: user.email } };
}

const studioIdOf = (fd: FormData): string | null => {
  const v = fd.get("studioId");
  return typeof v === "string" && UUID.test(v) ? v.toLowerCase() : null;
};
const reasonOf = (fd: FormData): string | null => {
  const v = fd.get("reason");
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t.length >= 1 && t.length <= REASON_MAX ? t : null;
};
const done = (path: string) => revalidatePath(path);

export async function setStudioFrontDeskAction(formData: FormData): Promise<FrontDeskActionResult> {
  const auth = await authorize();
  if ("refusal" in auth) return auth.refusal;
  const studioId = studioIdOf(formData);
  if (!studioId) return { ok: false, message: "Choose a studio from the list." };
  const on = formData.get("on");
  if (on !== "true" && on !== "false") return { ok: false, message: "Choose on or off." };
  // One command for one studio (0420), the same one the studio's own Front Desk page uses. This screen never changes the seat limit with the switch.
  const out = await setStudioFrontDesk({ studioId, on: on === "true", seatLimit: null }, auth.actor);
  if (out.kind === "refused") return { ok: false, message: REFUSED };
  if (out.kind === "unknown") { done("/admin/front-desk"); return { ok: false, message: UNKNOWN }; }
  if (out.status === "not_found") return { ok: false, message: NOT_FOUND_NOTICE };
  if (out.status === "other_studios_listed") return { ok: false, message: otherStudiosListedNotice(out.otherStudios) };
  done("/admin/front-desk");
  if (out.status === "unchanged") return { ok: true, message: on === "true" ? "Already on." : "It was not on." };
  if (out.status === "disabled") return { ok: true, message: switchedOffNotice(out.invitationsRevoked) };
  return { ok: true, message: "Front desk switched on for this studio." };
}

export async function grantSeatsAction(formData: FormData): Promise<FrontDeskActionResult> {
  const auth = await authorize();
  if ("refusal" in auth) return auth.refusal;
  const studioId = studioIdOf(formData);
  if (!studioId) return { ok: false, message: "Choose a studio from the list." };
  const seatsRaw = formData.get("seats");
  const seats = typeof seatsRaw === "string" && /^\d{1,2}$/.test(seatsRaw) ? Number(seatsRaw) : NaN;
  if (!Number.isInteger(seats) || seats < 1 || seats > 50) return { ok: false, message: "Seats must be a whole number from 1 to 50." };
  const source = formData.get("source");
  if (typeof source !== "string" || !(SEAT_SOURCES as readonly string[]).includes(source)) return { ok: false, message: "Choose where the seats come from." };
  const reason = reasonOf(formData);
  if (!reason) return { ok: false, message: `A reason of 1 to ${REASON_MAX} characters is required.` };
  // One key per rendered form (the page makes it): the database turns the same key arriving twice, overlapping or not, into ONE grant.
  const keyRaw = formData.get("operationKey");
  if (typeof keyRaw !== "string" || !UUID.test(keyRaw)) return { ok: false, message: "Reload the page and try again." };
  const operationKey = keyRaw;
  let expiresAt: string | null = null;
  const exp = formData.get("expiresAt");
  if (typeof exp === "string" && exp.trim() !== "") {
    // A date (end of that UTC day) from the date input; never a free timestamp.
    if (!/^\d{4}-\d{2}-\d{2}$/.test(exp)) return { ok: false, message: "Enter the expiry as a date." };
    const t = Date.parse(`${exp}T23:59:59Z`);
    if (!Number.isFinite(t) || t <= Date.now()) return { ok: false, message: "The expiry must be in the future." };
    expiresAt = new Date(t).toISOString();
  }
  const out = await grantFrontDeskSeats({ studioId, seats, source: source as SeatSource, reason, expiresAt, operationKey: operationKey.toLowerCase() }, auth.actor);
  if (out.kind === "refused") return { ok: false, message: REFUSED };
  if (out.kind === "unknown") { done("/admin/front-desk"); return { ok: false, message: UNKNOWN }; }
  done("/admin/front-desk");
  return { ok: true, message: "Seats granted." };
}

export async function revokeSeatsAction(formData: FormData): Promise<FrontDeskActionResult> {
  const auth = await authorize();
  if ("refusal" in auth) return auth.refusal;
  const seatId = formData.get("seatId");
  if (typeof seatId !== "string" || !UUID.test(seatId)) return { ok: false, message: "Choose a grant from the list." };
  const reason = reasonOf(formData);
  if (!reason) return { ok: false, message: `A reason of 1 to ${REASON_MAX} characters is required.` };
  const out = await revokeFrontDeskSeats({ seatId: seatId.toLowerCase(), reason }, auth.actor);
  if (out.kind === "refused") return { ok: false, message: REFUSED };
  if (out.kind === "unknown") { done("/admin/front-desk"); return { ok: false, message: UNKNOWN }; }
  done("/admin/front-desk");
  if (out.status === "not_found") return { ok: false, message: "That grant was not found." };
  if (out.status === "already_revoked") return { ok: true, message: "Already revoked." };
  return {
    ok: true,
    message: out.seatsOverLimit > 0
      ? `Revoked. ${out.seatsOverLimit} receptionist${out.seatsOverLimit === 1 ? " is" : "s are"} now over the seat limit and cannot use the front desk. Nothing was deleted.`
      : "Revoked.",
  };
}
