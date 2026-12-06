"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { isAdmin } from "@/lib/admin";
import {
  NOT_FOUND_NOTICE, otherStudiosListedNotice, REFUSED_NOTICE, SEAT_LIMIT_MAX, setStudioFrontDesk, switchedOffNotice, UNKNOWN_NOTICE,
} from "@/lib/rollouts/front-desk-admin";

// Hone Admin -> Studios -> [Studio] -> Front Desk (0420). Re-checks isAdmin itself (the layout and the page are not the gate), takes the actor from
// the AUTHENTICATED SESSION and never from the form, and reads only studioId, on and seatLimit. The database decides everything else and audits it.

export type StudioFrontDeskResult = { ok: boolean; message: string; otherStudiosListed?: boolean };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SEAT_LIMIT_MESSAGE = `Seats must be a whole number from 1 to ${SEAT_LIMIT_MAX}.`;
const seatWord = (n: number) => `${n} receptionist ${n === 1 ? "seat" : "seats"}`;

export async function setStudioFrontDeskFromStudioPage(formData: FormData): Promise<StudioFrontDeskResult> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user || !user.email || !isAdmin(user.email)) return { ok: false, message: "Not authorized." };
  const actor = { userId: user.id, email: user.email };

  const idRaw = formData.get("studioId");
  if (typeof idRaw !== "string" || !UUID.test(idRaw)) return { ok: false, message: "This studio could not be identified. Reload the page." };
  const studioId = idRaw.toLowerCase();
  const on = formData.get("on");
  if (on !== "true" && on !== "false") return { ok: false, message: "Choose on or off." };
  let seatLimit: number | null = null;
  if (on === "true") {
    const raw = formData.get("seatLimit");
    seatLimit = typeof raw === "string" && /^\d{1,2}$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isInteger(seatLimit) || seatLimit < 1 || seatLimit > SEAT_LIMIT_MAX) return { ok: false, message: SEAT_LIMIT_MESSAGE };
  }

  const out = await setStudioFrontDesk({ studioId, on: on === "true", seatLimit }, actor);
  const refresh = () => {
    revalidatePath(`/admin/studios/${studioId}/front-desk`);
    revalidatePath(`/admin/studios/${studioId}`);
    revalidatePath("/admin/front-desk");
  };
  if (out.kind === "refused") return { ok: false, message: REFUSED_NOTICE };
  if (out.kind === "unknown") { refresh(); return { ok: false, message: UNKNOWN_NOTICE }; }
  switch (out.status) {
    case "not_found":
      return { ok: false, message: NOT_FOUND_NOTICE };
    case "other_studios_listed":
      return { ok: false, message: otherStudiosListedNotice(out.otherStudios), otherStudiosListed: true };
    case "unchanged":
      return { ok: true, message: on === "true" ? `Nothing to change: Front Desk is already on with ${seatWord(out.seatLimit)}.` : "Nothing to change: Front Desk is already off." };
    case "enabled":
      refresh();
      return { ok: true, message: `Front Desk is on for this studio, with ${seatWord(out.seatLimit)}.` };
    case "seat_limit_set":
      refresh();
      return { ok: true, message: `Seat limit saved: ${seatWord(out.seatLimit)}.` };
    case "disabled":
      refresh();
      return { ok: true, message: switchedOffNotice(out.invitationsRevoked) };
  }
}
