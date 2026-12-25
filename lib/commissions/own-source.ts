import "server-only";

import { dbErrorCode } from "@/lib/logging/error-class";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { createAdminClient } from "@/lib/supabase/admin-server";

import { openBook, type Book, type Entry, type Source } from "./book";

// Security: on a shared visit the payment, the pool and everyone's minutes would show a colleague's pay.
const bare = (e: Entry): Entry => {
  if (!e.detail.share) return e;
  const { split, minutes } = e.detail.share;
  return { ...e, detail: { ...e.detail, gross: undefined, tax: undefined, net: undefined, pool: undefined, share: { split, minutes, part: 0, of: 0, people: 0 } } };
};

// Security: the whole studio is worked out so amounts equal the owner's; only this person's part leaves here.
export function ownPart(source: Source, who: string): { source: Source; book: Book } {
  const book = openBook(source);
  const entries = book.entries.filter((e) => e.practitioner === who).map(bare);
  const visits = new Set(entries.map((e) => e.visit));
  return {
    source: {
      ...source, fingerprint: null, unlinked: [], agreements: [],
      visits: source.visits.filter((v) => visits.has(v.id)).map((v) => ({ ...v, client_id: null, booked: null, chart: [], set: null, events: [] })),
      adjustments: source.adjustments.filter((a) => a.practitioner_id === who),
      statements: source.statements.filter((s) => s.practitioner_id === who).map((s) => ({ ...s, lines: [] })),
    },
    book: { entries, reviews: [], closedThrough: new Map([...book.closedThrough].filter(([k]) => k.startsWith(`${who}|`))), held: new Set([...book.held].filter((v) => visits.has(v))) },
  };
}

// Security: pass the signed-in person's own id, never one from the address.
export async function loadOwnBook(studioId: string, signedInPractitionerId: string): Promise<{ source: Source; book: Book } | null> {
  const { data, error } = await createAdminClient().rpc("commission_own_source", { p_studio_id: studioId, p_practitioner_id: signedInPractitionerId, p_livemode: inferStripeLivemode() });
  if (error) throw new Error(`Failed to load earnings: ${dbErrorCode(error)}`);
  return data ? ownPart(data as Source, signedInPractitionerId) : null;
}
