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

export async function loadAftercareOverrides(
  admin: AdminLike,
  appointmentId: string,
  studioId: string,
): Promise<{ ok: true; overrides: AftercareOverrides } | { ok: false }> {
  const { data, error } = await admin
    .from("appointments")
    .select("postcare_override_text, postcare_skipped_at, service:services(postcare_aftercare_text, postcare_auto_send)")
    .eq("id", appointmentId)
    .eq("studio_id", studioId)
    .maybeSingle();
  if (error) {
    if (OVERRIDE_COLUMNS.some((c) => isMissingColumnError(error, c))) {
      return { ok: true, overrides: NO_AFTERCARE_OVERRIDES };
    }
    return { ok: false };
  }
  if (!data) return { ok: false };
  const rawService = (data as { service?: unknown }).service;
  const service = (Array.isArray(rawService) ? rawService[0] : rawService) as
    | { postcare_aftercare_text?: unknown; postcare_auto_send?: unknown }
    | null
    | undefined;
  const row = data as { postcare_override_text?: unknown; postcare_skipped_at?: unknown };
  return {
    ok: true,
    overrides: {
      serviceText: text(service?.postcare_aftercare_text),
      serviceAutoSend: typeof service?.postcare_auto_send === "boolean" ? service.postcare_auto_send : null,
      visitText: text(row.postcare_override_text),
      visitSkippedAt: typeof row.postcare_skipped_at === "string" ? row.postcare_skipped_at : null,
    },
  };
}
