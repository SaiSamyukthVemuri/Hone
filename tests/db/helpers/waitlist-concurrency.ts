import { expect } from "vitest";
import { adminQuery } from "./harness";
import type { EventRow } from "./event-order";

export type ObservedEvent = EventRow & { id: string };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function waitUntilBlocked(pid: number, timeoutMs = 12000): Promise<string | null> {
  return (await observeUntilBlocked(pid, timeoutMs)).lockWait;
}

type BlockObservation = {
  lockWait: string | null;
  lastSeen: string;
  polls: number;
  elapsedMs: number;
};

async function observeUntilBlocked(pid: number, timeoutMs: number): Promise<BlockObservation> {
  const startedAt = Date.now();
  const deadline = startedAt + timeoutMs;
  let lastSeen = "the backend was never seen in pg_stat_activity";
  let polls = 0;
  while (Date.now() < deadline) {
    polls += 1;
    const r = await adminQuery(
      `select state, wait_event_type, wait_event, left(query, 60) as query
         from pg_stat_activity where pid = $1`,
      [pid],
    );
    const row = r.rows[0] as
      | { state: string; wait_event_type: string | null; wait_event: string | null; query: string }
      | undefined;
    if (row) {
      lastSeen = `state=${row.state} wait=${row.wait_event_type ?? "none"}/${row.wait_event ?? "none"} query=${JSON.stringify(row.query)}`;
      if (row.wait_event_type === "Lock") {
        return {
          lockWait: `${row.wait_event_type}/${row.wait_event}`,
          lastSeen,
          polls,
          elapsedMs: Date.now() - startedAt,
        };
      }
    }
    await sleep(50);
  }
  return { lockWait: null, lastSeen, polls, elapsedMs: Date.now() - startedAt };
}

export async function expectBlockedOn(pid: number, why: string): Promise<string> {
  const seen = await observeUntilBlocked(pid, 12000);
  expect(
    seen.lockWait,
    `${why} — the backend never reached a Lock wait after ${seen.polls} polls over ` +
      `${seen.elapsedMs}ms. Last seen: ${seen.lastSeen}`,
  ).not.toBeNull();
  return seen.lockWait as string;
}

export async function expectInvisibleWhileUncommitted(entryId: string, why: string): Promise<void> {
  const r = await adminQuery(
    `select count(*)::int as c from public.new_client_waitlist_entries where id = $1`,
    [entryId],
  );
  expect(r.rows[0].c as number, `${why} — the uncommitted row was visible`).toBe(0);
}

export async function expectStillSees(
  entryId: string,
  status: string,
  why: string,
): Promise<void> {
  const r = await adminQuery(
    `select status from public.new_client_waitlist_entries where id = $1`,
    [entryId],
  );
  expect(r.rows[0]?.status as string, `${why} — the uncommitted transition was visible`).toBe(
    status,
  );
}

export type PostgresTemporalRelation = "eq" | "lt" | "lte" | "gt" | "gte";

const RELATION_SQL: Record<PostgresTemporalRelation, string> = {
  eq: "=",
  lt: "<",
  lte: "<=",
  gt: ">",
  gte: ">=",
};

export async function expectPostgresTemporalRelation(
  source: {
    sql: string;
    params?: readonly unknown[];
    relation: PostgresTemporalRelation;
  },
  why: string,
): Promise<void> {
  const op = RELATION_SQL[source.relation];
  if (!op) throw new Error(`unknown temporal relation ${source.relation}`);
  const r = await adminQuery(
    `select src.l ${op} src.r                                    as holds,
            to_char(src.l, 'YYYY-MM-DD"T"HH24:MI:SS.USOF')       as left_ts,
            to_char(src.r, 'YYYY-MM-DD"T"HH24:MI:SS.USOF')       as right_ts,
            round(extract(epoch from (src.l - src.r)) * 1000000)::bigint as delta_us
       from (${source.sql}) as src(l, r)`,
    [...(source.params ?? [])],
  );
  expect(r.rows, `${why} — the relation query matched no row`).toHaveLength(1);
  const row = r.rows[0] as {
    holds: boolean | null;
    left_ts: string | null;
    right_ts: string | null;
    delta_us: string | null;
  };
  expect(
    row.holds,
    `${why} — expected left ${source.relation} right, but left ${row.left_ts} is ` +
      `${row.delta_us}us from right ${row.right_ts}`,
  ).toBe(true);
}

export async function expectPostgresOrdered(
  source: { sql: string; params?: readonly unknown[] },
  why: string,
): Promise<void> {
  await expectPostgresTemporalRelation({ ...source, relation: "gte" }, why);
}

export async function expectPostgresSameInstant(
  source: { sql: string; params?: readonly unknown[] },
  why: string,
): Promise<void> {
  await expectPostgresTemporalRelation({ ...source, relation: "eq" }, why);
}

export async function expectChainChronological(
  eventIdsInOrder: readonly string[],
  why: string,
): Promise<void> {
  if (eventIdsInOrder.length < 2) return;
  const r = await adminQuery(
    `with seq as (
       select t.ord, e.occurred_at
         from unnest($1::uuid[]) with ordinality as t(id, ord)
         join public.new_client_waitlist_entry_events e on e.id = t.id
     ),
     paired as (
       select ord, occurred_at,
              lag(occurred_at) over (order by ord) as prev
         from seq
     )
     select count(*) filter (where prev is not null and occurred_at < prev) as inversions,
            count(*)                                                        as rows_found,
            min(to_char(occurred_at, 'YYYY-MM-DD"T"HH24:MI:SS.USOF'))
              filter (where prev is not null and occurred_at < prev)        as first_bad,
            min(round(extract(epoch from (occurred_at - prev)) * 1000000)::bigint)
              filter (where prev is not null and occurred_at < prev)        as worst_delta_us
       from paired`,
    [[...eventIdsInOrder]],
  );
  const row = r.rows[0] as {
    inversions: string;
    rows_found: string;
    first_bad: string | null;
    worst_delta_us: string | null;
  };
  expect(
    Number(row.rows_found),
    `${why} — the chain referenced ${eventIdsInOrder.length} events but ` +
      `${row.rows_found} were found`,
  ).toBe(eventIdsInOrder.length);
  expect(
    Number(row.inversions),
    `${why} — the log runs backwards at ${row.first_bad} (${row.worst_delta_us}us)`,
  ).toBe(0);
}

export async function readStoredInstant(
  sql: string,
  params: readonly unknown[] = [],
): Promise<string | null> {
  const r = await adminQuery(
    `select to_char(src.t, 'YYYY-MM-DD"T"HH24:MI:SS.USOF') as ts from (${sql}) as src(t)`,
    [...params],
  );
  expect(r.rows, "the instant query matched no row").toHaveLength(1);
  return (r.rows[0] as { ts: string | null }).ts;
}

export async function eventIdSet(entryId: string): Promise<Set<string>> {
  const r = await adminQuery(
    `select id from public.new_client_waitlist_entry_events where entry_id = $1`,
    [entryId],
  );
  return new Set(r.rows.map((x: Record<string, unknown>) => x.id as string));
}

export async function newEventsSince(
  entryId: string,
  before: Set<string>,
): Promise<ObservedEvent[]> {
  const rows = (
    await adminQuery(
      `select id, from_status, to_status, occurred_at
         from public.new_client_waitlist_entry_events where entry_id = $1`,
      [entryId],
    )
  ).rows as ObservedEvent[];
  return rows.filter((r) => !before.has(r.id));
}

export function pickEvent(events: ObservedEvent[], from: string, to: string): ObservedEvent {
  const hits = events.filter((e) => e.from_status === from && e.to_status === to);
  expect(hits, `expected exactly one new ${from}->${to} event`).toHaveLength(1);
  return hits[0];
}

export async function expectExactlyOneNewEvent(
  entryId: string,
  before: Set<string>,
  from: string | null,
  to: string,
): Promise<ObservedEvent> {
  const fresh = await newEventsSince(entryId, before);
  const seen = fresh.map((r) => `${r.from_status}->${r.to_status}`).join(", ") || "none";
  expect(fresh, `expected exactly ONE new ${from}->${to} event, saw: ${seen}`).toHaveLength(1);
  expect(fresh[0].from_status).toBe(from);
  expect(fresh[0].to_status).toBe(to);
  return fresh[0];
}
