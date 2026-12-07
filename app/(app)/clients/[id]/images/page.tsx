import Link from "next/link";
import { clientDisplayName } from "@/lib/clients/identity";
import { preferredNameColumn, readWithPreferredName } from "@/lib/clients/preferred-name-read";
import { notFound } from "next/navigation";
import {
  requirePractitionerWithStudio,
  getSessionBlockAreasByBlockIds,
} from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import {
  TREATMENT_IMAGES_BUCKET,
  TREATMENT_IMAGE_SIGNED_URL_TTL_SECONDS,
  validateTreatmentImagePath,
  buildTreatmentImageThumbPath,
} from "@/lib/images/treatment-images";
import {
  treatmentPhotoScopeLabel,
  treatmentPhotoAreaLabel,
  sessionBlockOptionLabel,
  type SessionBlockAreaInput,
} from "./photo-context";
import {
  TreatmentImagesManager,
  type SessionAttachOption,
} from "./TreatmentImagesManager";
import { getPhotoConsentStateForClient } from "@/lib/consent/queries";
import { photoConsentSummary } from "@/lib/consent/signed-record";
import { dbErrorCode } from "@/lib/logging/error-class";
import { clientPortraitEnabled } from "@/lib/images/portrait-policy";

export const dynamic = "force-dynamic";

export default async function ClientImagesPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const { studio } = await requirePractitionerWithStudio();
  const portraitEnabled = clientPortraitEnabled();

  const supabase = await createClient();
  const { data: client, error: clientErr } = await readWithPreferredName((includePreferred) =>
    supabase
    .from("clients")
    .select(`id, ${preferredNameColumn(includePreferred)}name, portrait_image_id`)
    .eq("studio_id", studio.id)
    .eq("id", id)
    .maybeSingle<{ id: string; name: string; preferred_name?: string | null; portrait_image_id: string | null }>(),
  );
  if (clientErr) throw new Error(`db_error:${dbErrorCode(clientErr)}`);
  if (!client) notFound();

  const { data: images, error: imgErr } = await supabase
    .from("treatment_images")
    .select(
      "id, original_filename, created_at, storage_bucket, storage_path, session_id, session_block_id, practitioner_note, capture_stage, sessions ( started_at, record_status ), session_blocks ( primary_area, side, custom_area_detail )",
    )
    .eq("studio_id", studio.id)
    .eq("client_id", id)
    .is("deleted_at", null)
    .order("created_at", { ascending: false });
  if (imgErr) throw new Error(`db_error:${dbErrorCode(imgErr)}`);

  const meta = (images ?? []) as Array<{
    id: string;
    original_filename: string | null;
    created_at: string;
    storage_bucket: string;
    storage_path: string;
    session_id: string | null;
    session_block_id: string | null;
    practitioner_note: string | null;
    capture_stage: "before" | "after" | null;
    sessions:
      | { started_at: string; record_status: string | null }
      | { started_at: string; record_status: string | null }[]
      | null;
    session_blocks: SessionBlockAreaInput | SessionBlockAreaInput[];
  }>;
  const photoAreasByBlock = await getSessionBlockAreasByBlockIds(
    meta
      .map((m) => m.session_block_id)
      .filter((x): x is string => Boolean(x)),
    studio.id,
  );
  const admin = createAdminClient();
  const rows = await Promise.all(
    meta.map(async (m) => {
      let previewUrl: string | null = null;
      let thumbUrl: string | null = null;
      const pathOk = validateTreatmentImagePath({
        expectedStudioId: studio.id,
        rowStudioId: studio.id,
        rowClientId: id,
        storageBucket: m.storage_bucket,
        storagePath: m.storage_path,
      }).ok;
      if (pathOk) {
        try {
          const { data } = await admin.storage
            .from(TREATMENT_IMAGES_BUCKET)
            .createSignedUrl(
              m.storage_path,
              TREATMENT_IMAGE_SIGNED_URL_TTL_SECONDS,
            );
          previewUrl = data?.signedUrl ?? null;
        } catch {
          previewUrl = null;
        }
        const thumbPath = previewUrl
          ? buildTreatmentImageThumbPath(m.storage_path)
          : null;
        if (thumbPath) {
          try {
            const { data } = await admin.storage
              .from(TREATMENT_IMAGES_BUCKET)
              .createSignedUrl(thumbPath, TREATMENT_IMAGE_SIGNED_URL_TTL_SECONDS);
            thumbUrl = data?.signedUrl ?? null;
          } catch {
            thumbUrl = null;
          }
        }
      }
      const rawBlock = Array.isArray(m.session_blocks)
        ? (m.session_blocks[0] ?? null)
        : (m.session_blocks ?? null);
      const block: SessionBlockAreaInput = rawBlock
        ? {
            ...rawBlock,
            structured_areas: m.session_block_id
              ? (photoAreasByBlock.get(m.session_block_id) ?? [])
              : [],
          }
        : null;
      const session = Array.isArray(m.sessions)
        ? (m.sessions[0] ?? null)
        : (m.sessions ?? null);
      return {
        id: m.id,
        clientScope: m.session_id == null && m.session_block_id == null,
        visitPhoto:
          m.session_id != null &&
          session?.record_status !== "finalized" &&
          session?.record_status !== "void",
        captureStage: m.capture_stage ?? null,
        sessionDate: session?.started_at ?? null,
        note: m.practitioner_note ?? null,
        createdAt: m.created_at,
        previewUrl,
        thumbUrl,
        scopeLabel: treatmentPhotoScopeLabel({
          sessionId: m.session_id,
          sessionBlockId: m.session_block_id,
        }),
        areaLabel: treatmentPhotoAreaLabel(m.session_block_id, block),
      };
    }),
  );

  const { data: sessionRows, error: sessErr } = await supabase
    .from("sessions")
    .select(
      "id, started_at, record_status, session_blocks ( id, primary_area, side, custom_area_detail )",
    )
    .eq("studio_id", studio.id)
    .eq("client_id", id)
    .order("started_at", { ascending: false })
    .limit(12);
  if (sessErr) throw new Error(`db_error:${dbErrorCode(sessErr)}`);
  type EmbeddedBlock = { id: string } & NonNullable<SessionBlockAreaInput>;
  const optionAreasByBlock = await getSessionBlockAreasByBlockIds(
    (sessionRows ?? []).flatMap((s) => {
      const raw = s.session_blocks;
      const blocks = (
        Array.isArray(raw) ? raw : raw ? [raw] : []
      ) as unknown as EmbeddedBlock[];
      return blocks.map((b) => b.id);
    }),
    studio.id,
  );
  const sessionOptions: SessionAttachOption[] = (sessionRows ?? []).map((s) => {
    const raw = s.session_blocks;
    const blocks = (
      Array.isArray(raw) ? raw : raw ? [raw] : []
    ) as unknown as EmbeddedBlock[];
    return {
      id: s.id as string,
      startedAt: s.started_at as string,
      recordStatus: s.record_status,
      blocks: blocks.map((b) => ({
        id: b.id,
        areaLabel: sessionBlockOptionLabel({
          ...b,
          structured_areas: optionAreasByBlock.get(b.id) ?? [],
        }),
      })),
    };
  });

  const photoConsentState = await getPhotoConsentStateForClient(studio.id, id);
  const photoConsent = photoConsentState ? photoConsentSummary(photoConsentState) : null;

  return (
    <div className="flex flex-col gap-6">
      <Link
        href={`/clients/${id}`}
        className="min-w-0 [overflow-wrap:anywhere] text-sm text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-100"
      >
        ← {clientDisplayName(client)}
      </Link>
      <header>
        <h1 className="text-3xl font-semibold tracking-tight">Treatment Photos</h1>
        <p className="mt-1 text-sm text-neutral-500">
          Stored privately. Visible to practitioners in this studio.
        </p>
      </header>
      {photoConsent && (
        <p
          role="status"
          className={
            photoConsent.tone === "ok"
              ? "rounded-md border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm font-medium text-emerald-900 dark:border-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-200"
              : photoConsent.tone === "warn"
                ? "rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm font-medium text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200"
                : "rounded-md border border-neutral-300 bg-neutral-50 px-3 py-2 text-sm font-medium text-neutral-700 dark:border-neutral-700 dark:bg-neutral-900/50 dark:text-neutral-300"
          }
        >
          {photoConsent.label}
        </p>
      )}
      <TreatmentImagesManager
        clientId={id}
        images={rows}
        sessionOptions={sessionOptions}
        portraitEnabled={portraitEnabled}
        portraitImageId={portraitEnabled ? (client.portrait_image_id ?? null) : null}
      />
    </div>
  );
}
