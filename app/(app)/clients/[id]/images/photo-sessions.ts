import "server-only";
import { getSessionBlockAreasByBlockIds } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";
import { dbErrorCode } from "@/lib/logging/error-class";
import { sessionBlockOptionLabel, type SessionBlockAreaInput } from "./photo-context";
import { type SessionAttachOption } from "./PhotoUploadForm";

export async function loadPhotoSessions(supabase: Awaited<ReturnType<typeof createClient>>, studioId: string, clientId: string): Promise<SessionAttachOption[]> {
  const { data: sessionRows, error: sessErr } = await supabase
    .from("sessions")
    .select(
      "id, started_at, record_status, session_blocks ( id, primary_area, side, custom_area_detail )",
    )
    .eq("studio_id", studioId)
    .eq("client_id", clientId)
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
    studioId,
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


  return sessionOptions;
}
