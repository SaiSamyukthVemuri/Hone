import { TODO_DISCLOSURE_LIMIT } from "@/lib/dashboard/todo-model";
import { clientDisplayName } from "@/lib/clients/identity";
import { preferredNameColumn, readWithPreferredName } from "@/lib/clients/preferred-name-read";
import { createClient } from "@/lib/supabase/server";
import {
  NOTABLE_CODED_REACTION_TYPES,
  type ReactionType,
} from "@/lib/sessions/clinical-response";
import { notableReactionLabel } from "@/lib/sessions/reaction-unified";

export const NOTABLE_REACTIONS: ReadonlyArray<ReactionType> =
  NOTABLE_CODED_REACTION_TYPES;

export type AttentionSessionInput = {
  id: string;
  client_id: string;
  client_name: string;
  started_at: string;
  next_session_note: string | null;
};

export type AttentionBlockInput = {
  session_id: string;
  caution_for_next_session: boolean;
  caution_note: string | null;
  reaction_type: string | null;
  tolerance_rating: number | null;
  observation_chips_list?: ReadonlyArray<unknown>;
};

export type ClientNeedingAttention = {
  clientId: string;
  clientName: string;
  attentionDate: string;
  stateStamp?: string;
  hasWatch: boolean;
  hasPlan: boolean;
  notableReactionLabel: string | null;
  latestToleranceRating: number | null;
  previewLine: string;
};

export type ClientsNeedingAttention = {
  totalClients: number;
  clients: ClientNeedingAttention[];
  scanCapped: boolean;
};

function stateFingerprint(parts: ReadonlyArray<unknown>): string {
  const text = JSON.stringify(parts);
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ (c + i), 0x85ebca6b) >>> 0;
  }
  return a.toString(16).padStart(8, "0") + b.toString(16).padStart(8, "0");
}

export function buildClientsNeedingAttention(
  sessionsNewestFirst: ReadonlyArray<AttentionSessionInput>,
  blocks: ReadonlyArray<AttentionBlockInput>,
  options: { limit?: number; scanCapped?: boolean } = {},
): ClientsNeedingAttention {
  const limit = options.limit ?? 5;
  const blocksBySession = new Map<string, AttentionBlockInput[]>();
  for (const b of blocks) {
    const list = blocksBySession.get(b.session_id) ?? [];
    list.push(b);
    blocksBySession.set(b.session_id, list);
  }

  type Acc = {
    clientName: string;
    watchDate: string | null;
    reactionDate: string | null;
    hasWatch: boolean;
    hasPlan: boolean;
    watchText: string | null;
    notableReactionLabel: string | null;
    latestToleranceRating: number | null;
    watchSourceFound: boolean;
    latestChartedSeen: boolean;
    watchSessionId: string | null;
    chartedSessionId: string | null;
    chartedState: string;
  };
  const byClient = new Map<string, Acc>();

  for (const s of sessionsNewestFirst) {
    const acc = byClient.get(s.client_id) ?? {
      clientName: s.client_name,
      watchDate: null,
      reactionDate: null,
      hasWatch: false,
      hasPlan: false,
      watchText: null,
      notableReactionLabel: null,
      latestToleranceRating: null,
      watchSourceFound: false,
      latestChartedSeen: false,
      watchSessionId: null,
      chartedSessionId: null,
      chartedState: "",
    };
    const sessionBlocks = blocksBySession.get(s.id) ?? [];

    if (!acc.latestChartedSeen && sessionBlocks.length > 0) {
      acc.latestChartedSeen = true;
      acc.chartedSessionId = s.id;
      acc.chartedState = JSON.stringify(
        sessionBlocks.map((b) => [b.caution_for_next_session, b.caution_note, b.reaction_type, b.tolerance_rating, b.observation_chips_list ?? []]),
      );
      for (const b of sessionBlocks) {
        if (!acc.notableReactionLabel) {
          const label = notableReactionLabel(
            b.reaction_type,
            b.observation_chips_list ?? [],
          );
          if (label) {
            acc.notableReactionLabel = label;
            acc.reactionDate = s.started_at;
          }
        }
        if (acc.latestToleranceRating == null && b.tolerance_rating != null) {
          acc.latestToleranceRating = b.tolerance_rating;
        }
      }
    }

    if (!acc.watchSourceFound) {
      const cautionBlock = sessionBlocks.find(
        (b) => b.caution_for_next_session || b.caution_note?.trim(),
      );
      if (cautionBlock) {
        acc.watchSourceFound = true;
        acc.hasWatch = true;
        acc.watchDate = s.started_at;
        acc.watchSessionId = s.id;
        acc.watchText =
          cautionBlock.caution_note?.trim() || "Previously noted";
      }
    }

    if (!acc.hasPlan && (s.next_session_note?.trim() || null)) {
      acc.hasPlan = true;
    }
    byClient.set(s.client_id, acc);
  }

  const included = [...byClient.entries()]
    .filter(([, a]) => a.hasWatch || a.notableReactionLabel !== null)
    .map(([clientId, a]) => ({
      clientId,
      clientName: a.clientName,
      attentionDate:
        a.watchDate && a.reactionDate
          ? a.watchDate > a.reactionDate
            ? a.watchDate
            : a.reactionDate
          : (a.watchDate ?? a.reactionDate ?? ""),
      stateStamp: stateFingerprint([a.watchSessionId, a.watchText, a.chartedSessionId, a.chartedState]),
      hasWatch: a.hasWatch,
      hasPlan: a.hasPlan,
      notableReactionLabel: a.notableReactionLabel,
      latestToleranceRating: a.latestToleranceRating,
      previewLine:
        a.watchText ??
        (a.notableReactionLabel
          ? `Latest recorded reaction: ${a.notableReactionLabel}`
          : ""),
    }))
    .sort((x, y) => {
      if (x.hasWatch !== y.hasWatch) return x.hasWatch ? -1 : 1;
      if (x.attentionDate !== y.attentionDate) {
        return x.attentionDate < y.attentionDate ? 1 : -1;
      }
      return x.clientId < y.clientId ? -1 : x.clientId > y.clientId ? 1 : 0;
    });

  return {
    totalClients: included.length,
    clients: included.slice(0, limit),
    scanCapped: options.scanCapped ?? false,
  };
}

const SCAN_CAP = 200;

export async function getClientsNeedingAttention(
  studioId: string,
): Promise<ClientsNeedingAttention> {
  const supabase = await createClient();
  const { data: sessionRows, error: sessionsError } = await readWithPreferredName((withPreferred) =>
    supabase
      .from("sessions")
      .select(
        `id, client_id, started_at, next_session_note, client:clients(id, name, ${preferredNameColumn(withPreferred)}archived_at)`,
      )
      .eq("studio_id", studioId)
      .is("deleted_at", null)
      .order("started_at", { ascending: false })
      .limit(SCAN_CAP),
  );
  if (sessionsError) throw new Error("Failed to load clients needing attention");
  type Raw = {
    id: string;
    client_id: string;
    started_at: string;
    next_session_note: string | null;
    client:
      | { id: string; name: string; preferred_name?: string | null; archived_at: string | null }
      | { id: string; name: string; preferred_name?: string | null; archived_at: string | null }[]
      | null;
  };
  const sessions: AttentionSessionInput[] = ((sessionRows ?? []) as unknown as Raw[])
    .map((r) => {
      const c = Array.isArray(r.client) ? (r.client[0] ?? null) : r.client;
      return c && !c.archived_at
        ? {
            id: r.id,
            client_id: r.client_id,
            client_name: clientDisplayName(c),
            started_at: r.started_at,
            next_session_note: r.next_session_note,
          }
        : null;
    })
    .filter((r): r is AttentionSessionInput => r !== null);

  const { data: blockRows, error: blocksError } =
    sessions.length > 0
      ? await supabase
          .from("session_blocks")
          // Set-based, studio-scoped, one query: block fields + the block's live
          // entries' observation_chips embedded (PostgREST join, NOT N+1) so the
          // unified notable-reaction rule can read reaction chips too.
          .select(
            "session_id, caution_for_next_session, caution_note, reaction_type, tolerance_rating, electrolysis_entries(observation_chips, deleted_at)",
          )
          .eq("studio_id", studioId)
          .in(
            "session_id",
            sessions.map((s) => s.id),
          )
          .is("deleted_at", null)
      : { data: [], error: null };
  if (blocksError) throw new Error("Failed to load clients needing attention");

  type RawBlock = {
    session_id: string;
    caution_for_next_session: boolean;
    caution_note: string | null;
    reaction_type: string | null;
    tolerance_rating: number | null;
    electrolysis_entries?:
      | ReadonlyArray<{ observation_chips: unknown; deleted_at: string | null }>
      | null;
  };
  const blocks: AttentionBlockInput[] = ((blockRows ?? []) as RawBlock[]).map((b) => ({
    session_id: b.session_id,
    caution_for_next_session: b.caution_for_next_session,
    caution_note: b.caution_note,
    reaction_type: b.reaction_type,
    tolerance_rating: b.tolerance_rating,
    observation_chips_list: (b.electrolysis_entries ?? [])
      .filter((e) => e.deleted_at == null)
      .map((e) => e.observation_chips),
  }));

  return buildClientsNeedingAttention(sessions, blocks, {
    limit: TODO_DISCLOSURE_LIMIT,
    scanCapped: (sessionRows ?? []).length >= SCAN_CAP,
  });
}
