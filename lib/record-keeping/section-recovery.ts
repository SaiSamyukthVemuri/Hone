import { unstable_rethrow } from "next/navigation";

export type RecordsSurface = "records" | "records_print";

export type RecoveredRead<T> = { ok: true; value: T } | { ok: false };

export async function recoverRecordsRead<T>(
  surface: RecordsSurface,
  part: string,
  read: () => Promise<T>,
): Promise<RecoveredRead<T>> {
  try {
    return { ok: true, value: await read() };
  } catch (error) {
    unstable_rethrow(error);
    try {
      console.error(
        JSON.stringify({
          event: "record_keeping_section_unavailable",
          surface,
          part,
        }),
      );
    } catch {
      // Logging must never turn a recovered failure back into a throw.
    }
    return { ok: false };
  }
}
