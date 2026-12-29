import type { Appointment } from "@/lib/types/database";
import { isMissingColumnError } from "@/lib/db/missing-column";

export type AftercareOverrides = {
  serviceText: string | null;
  serviceAutoSend: boolean | null;
  visitText: string | null;
  visitSkippedAt: string | null;
};

export const NO_AFTERCARE_OVERRIDES: AftercareOverrides = Object.freeze({
  serviceText: null,
  serviceAutoSend: null,
  visitText: null,
  visitSkippedAt: null,
});

function text(v: unknown): string | null {
  return typeof v === "string" && v.trim().length > 0 ? v : null;
}

// Constraint: with every override NULL this returns the studio's own text and mode unchanged.
export function resolveVisitAftercare(
  studio: { aftercareText: string | null | undefined; deliveryMode: string | null | undefined },
  o: AftercareOverrides,
): { aftercareText: string | null | undefined; deliveryMode: string | null | undefined } {
  const aftercareText = o.visitText ?? o.serviceText ?? studio.aftercareText;
  if (o.visitSkippedAt) return { aftercareText, deliveryMode: "manual" };
  if (o.serviceAutoSend === null) return { aftercareText, deliveryMode: studio.deliveryMode };
  return { aftercareText, deliveryMode: o.serviceAutoSend ? "auto_on_complete" : "manual" };
}

const OVERRIDE_COLUMNS = [
  "postcare_override_text",
  "postcare_skipped_at",
  "postcare_aftercare_text",
  "postcare_auto_send",
];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AdminLike = { from: (table: string) => any };

type LoadedOverrides = { ok: true; overrides: AftercareOverrides; available: boolean } | { ok: false };

// Constraint: aftercare is not sent on an unread setting, so a brief read failure is tried once more.
export async function loadAftercareOverrides(admin: AdminLike, appointmentId: string, studioId: string): Promise<LoadedOverrides> {
  const first = await readAftercareOverrides(admin, appointmentId, studioId);
  return first.ok ? first : readAftercareOverrides(admin, appointmentId, studioId);
}

async function readAftercareOverrides(admin: AdminLike, appointmentId: string, studioId: string): Promise<LoadedOverrides> {
  const { data, error } = await admin
    .from("appointments")
    .select("postcare_override_text, postcare_skipped_at, service:services(postcare_aftercare_text, postcare_auto_send)")
    .eq("id", appointmentId)
    .eq("studio_id", studioId)
    .maybeSingle();
  if (error) {
    if (OVERRIDE_COLUMNS.some((c) => isMissingColumnError(error, c))) {
      return { ok: true, overrides: NO_AFTERCARE_OVERRIDES, available: false };
    }
    return { ok: false };
  }
  if (!data) return { ok: false };
  const rawService = (data as { service?: unknown }).service;
  const service = (Array.isArray(rawService) ? rawService[0] : rawService) as
    | { postcare_aftercare_text?: unknown; postcare_auto_send?: unknown }
    | null
    | undefined;
  const row = data as Partial<Pick<Appointment, "postcare_override_text" | "postcare_skipped_at">>;
  return {
    ok: true,
    available: true,
    overrides: {
      serviceText: text(service?.postcare_aftercare_text),
      serviceAutoSend: typeof service?.postcare_auto_send === "boolean" ? service.postcare_auto_send : null,
      visitText: text(row.postcare_override_text),
      visitSkippedAt: typeof row.postcare_skipped_at === "string" ? row.postcare_skipped_at : null,
    },
  };
}

export const AFTERCARE_TEXT_MAX = 5000;

export type ServiceAftercareChoice = "studio" | "on" | "off";

export function serviceAftercareChoice(autoSend: boolean | null | undefined): ServiceAftercareChoice {
  if (autoSend === true) return "on";
  if (autoSend === false) return "off";
  return "studio";
}

// Constraint: a form without the aftercare fields leaves both columns untouched; it never writes false.
export function parseServiceAftercare(
  formData: FormData,
):
  | { include: false }
  | { include: true; columns: { postcare_aftercare_text: string | null; postcare_auto_send: boolean | null } }
  | { error: string } {
  if (!formData.has("postcare_auto_send")) return { include: false };
  const choice = formData.get("postcare_auto_send");
  const autoSend = choice === "on" ? true : choice === "off" ? false : choice === "studio" ? null : undefined;
  if (autoSend === undefined) return { error: "Choose how aftercare is sent for this service." };
  const raw = formData.get("postcare_aftercare_text");
  const text = typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : null;
  if (text && text.length > AFTERCARE_TEXT_MAX) {
    return { error: `Keep this service's aftercare under ${AFTERCARE_TEXT_MAX.toLocaleString("en-US")} characters.` };
  }
  return { include: true, columns: { postcare_aftercare_text: text, postcare_auto_send: autoSend } };
}

export type VisitAftercareView = {
  aftercareText: string | null;
  source: "visit" | "service" | "studio" | "none";
  visitText: string | null;
  skipped: boolean;
  autoSend: boolean;
  editable: boolean;
};

export async function loadVisitAftercareView(
  db: AdminLike,
  appointmentId: string,
  studio: { id: string; postcare_aftercare_text: string | null | undefined; postcare_delivery_mode?: string | null },
): Promise<VisitAftercareView> {
  const loaded = await loadAftercareOverrides(db, appointmentId, studio.id);
  const overrides = loaded.ok ? loaded.overrides : NO_AFTERCARE_OVERRIDES;
  const resolved = resolveVisitAftercare(
    { aftercareText: studio.postcare_aftercare_text, deliveryMode: studio.postcare_delivery_mode },
    overrides,
  );
  const studioText = text(studio.postcare_aftercare_text);
  return {
    aftercareText: resolved.aftercareText ?? null,
    source: overrides.visitText ? "visit" : overrides.serviceText ? "service" : studioText ? "studio" : "none",
    visitText: overrides.visitText,
    skipped: overrides.visitSkippedAt !== null,
    autoSend: resolved.deliveryMode === "auto_on_complete",
    editable: loaded.ok && loaded.available,
  };
}

export function finishPostcareSettings(
  studio: { postcare_delivery_mode?: string | null; postcare_aftercare_text?: string | null },
  view: VisitAftercareView | null,
): { deliveryMode: string | null; aftercareText: string | null; configured: boolean } {
  if (!view) {
    const aftercareText = studio.postcare_aftercare_text ?? null;
    return { deliveryMode: studio.postcare_delivery_mode ?? null, aftercareText, configured: text(aftercareText) !== null };
  }
  return {
    deliveryMode: view.autoSend ? "auto_on_complete" : "manual",
    aftercareText: view.aftercareText,
    configured: text(view.aftercareText) !== null,
  };
}
