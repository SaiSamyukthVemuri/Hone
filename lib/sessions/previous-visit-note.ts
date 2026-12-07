import { createClient } from "@/lib/supabase/server";
import { dbErrorCode } from "@/lib/logging/error-class";

export type PreviousVisitNote = {
  note: string | null;
  unavailable: boolean;
  session: { id: string; startedAt: string } | null;
};

const NOTE_WINDOW = 10;

export async function loadPreviousVisitNote(input: {
  studioId: string;
  clientId: string;
  before: string;
}): Promise<PreviousVisitNote> {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("sessions")
      .select("id, started_at, next_session_note")
      .eq("studio_id", input.studioId)
      .eq("client_id", input.clientId)
      .is("deleted_at", null)
      // HON-10 row 1: a void session's note is never "From last visit".
      // record_status is NOT NULL (0119), so `neq` drops nothing else.
      .neq("record_status", "void")
      .not("next_session_note", "is", null)
      .lt("started_at", input.before)
      .order("started_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(NOTE_WINDOW);
    if (error) {
      logFailure(input.studioId, dbErrorCode(error));
      return { note: null, unavailable: true, session: null };
    }
    const rows = (Array.isArray(data) ? data : []) as Array<{
      id?: string | null;
      started_at?: string | null;
      next_session_note?: string | null;
    }>;
    for (const r of rows) {
      const text = r.next_session_note?.trim();
      if (text) {
        if (!r.id || !r.started_at) return { note: null, unavailable: true, session: null };
        return { note: text, unavailable: false, session: { id: r.id, startedAt: r.started_at } };
      }
    }
    return { note: null, unavailable: rows.length >= NOTE_WINDOW, session: null };
  } catch {
    logFailure(input.studioId, null);
    return { note: null, unavailable: true, session: null };
  }
}

function logFailure(studioId: string, code: string | null): void {
  console.error(
    JSON.stringify({
      event: "previous_visit_note_read_failed",
      code,
      studio_id: studioId,
      at: new Date().toISOString(),
    }),
  );
}
