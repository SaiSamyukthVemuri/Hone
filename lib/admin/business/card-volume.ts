import "server-only";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { dbErrorCode } from "@/lib/logging/error-class";
import { onSyntheticKappa } from "@/lib/sms/kappa-simulation";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { entriesIn, type Book } from "./definitions";
import { endOfDay, startOfDay, type Filters } from "./period";

export type CardVolume = { payments: number; cents: number; studios: number };
type Row = CardVolume & { currency: string };

// Constraint: the sample payments are the ones its fees belong to, at Hone's 0.5 percent.
function sampleVolume(book: Book, { period, currency }: Filters): CardVolume {
  const fees = entriesIn(book, period, currency).filter((e) => e.source === "platform_fee" && e.kind === "payment");
  return { payments: fees.length, cents: fees.reduce((sum, e) => sum + e.totalCents * 200, 0), studios: new Set(fees.map((e) => e.studioId)).size };
}

// Constraint: this money belongs to the studios, so it never enters the book. Null means unread.
export async function loadCardVolume(book: Book, filters: Filters): Promise<CardVolume | null> {
  await requirePlatformAdmin();
  if (book.mode === "sample") return sampleVolume(book, filters);
  const admin = createAdminClient();
  const { data, error } = await admin.rpc("hone_studio_card_volume", {
    p_live: !onSyntheticKappa(), p_from: new Date(startOfDay(filters.period.from)).toISOString(), p_to: new Date(endOfDay(filters.period.to)).toISOString(),
  });
  if (error || !Array.isArray(data)) {
    console.error(JSON.stringify({ event: "admin_card_volume_read_failed", code: error ? dbErrorCode(error) : "no_rows", timestamp: new Date().toISOString() }));
    return null;
  }
  const own = (data as Row[]).find((row) => row.currency === filters.currency);
  return { payments: Number(own?.payments ?? 0), cents: Number(own?.cents ?? 0), studios: Number(own?.studios ?? 0) };
}
