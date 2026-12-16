#!/usr/bin/env node

import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DAY = 86_400;
const SIX_HOURS = 21_600;
const MINUTE = 60;
const MAX_DAYS = 732;

export const INVENTORY_SQL = `
  select current_setting('server_version') as server_version,
    array(select distinct s.timezone from public.studios s where s.timezone is not null order by 1) as persisted,
    array(select name from pg_catalog.pg_timezone_names) as recognized
`;

export const SAMPLE_SQL = `
  with samples as (
    select w.zone, w.start_at, t.at,
      extract(epoch from (
        pg_catalog.timezone(w.zone, pg_catalog.to_timestamp(t.at))
        - pg_catalog.timezone('UTC', pg_catalog.to_timestamp(t.at))
      ))::int as seconds
    from pg_catalog.jsonb_to_recordset($1::jsonb) as w(zone text, start_at bigint, end_at bigint)
    cross join lateral pg_catalog.generate_series(w.start_at, w.end_at, $2::bigint) t(at)
  ), transitions as (
    select *, lag(seconds) over (partition by zone, start_at order by at) as previous,
      count(seconds) over (partition by zone, start_at) as samples
    from samples
  )
  select zone, start_at::double precision as start_at, at::double precision as at, seconds, samples::int as samples
  from transitions
  where seconds is distinct from previous
  order by zone, start_at, at
`;

export function parseArgs(argv, now = new Date()) {
  const args = [...argv];
  let useDbUrl = false;
  let days = MAX_DAYS;
  let from = now.toISOString().slice(0, 10);
  while (args.length) {
    const option = args.shift();
    if (option === "--db-url-env") useDbUrl = true;
    else if (option === "--days") {
      const count = args.shift() ?? "";
      days = /^\d+$/.test(count) ? Number(count) : NaN;
    } else if (option === "--from") from = args.shift() ?? "";
    else throw new Error("Unrecognized timezone parity option");
  }
  if (!useDbUrl) throw new Error("Select the trusted database explicitly with --db-url-env");
  if (!Number.isSafeInteger(days) || days < 1 || days > MAX_DAYS) throw new Error(`--days must be from 1 to ${MAX_DAYS}`);
  const date = new Date(`${from}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== from) {
    throw new Error("--from must be a valid UTC date (YYYY-MM-DD)");
  }
  return { startAt: date.getTime() / 1000, days };
}

function offsetFormatter(zone) {
  try {
    const format = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longOffset" });
    return (at) => {
      const name = format.formatToParts(at * 1000).find((part) => part.type === "timeZoneName")?.value;
      if (name === "GMT") return 0;
      const parts = /^GMT([+-])(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(name ?? "");
      if (!parts) throw new Error("Intl returned an unrecognized timezone offset");
      return (parts[1] === "-" ? -1 : 1) * (Number(parts[2]) * 3600 + Number(parts[3]) * 60 + Number(parts[4] ?? 0));
    };
  } catch {
    return null;
  }
}

function windowKey({ zone, start_at }) {
  return `${zone}\n${start_at}`;
}

function validatedRuns(rows, windows, step) {
  const expected = new Map(windows.map((window) => [windowKey(window), window]));
  const runs = new Map();
  for (const row of rows) {
    const key = windowKey(row);
    const window = expected.get(key);
    const list = runs.get(key) ?? [];
    const previous = list.at(-1);
    if (!window || !Number.isSafeInteger(row.at) ||
        !Number.isSafeInteger(row.seconds) || Math.abs(row.seconds) >= DAY ||
        row.samples !== (window.end_at - window.start_at) / step + 1 ||
        row.at < window.start_at || row.at > window.end_at || (row.at - window.start_at) % step !== 0 ||
        (previous ? previous.at >= row.at || previous.seconds === row.seconds : row.at !== window.start_at)) {
      throw new Error("Database returned incomplete or invalid timezone samples");
    }
    if (!previous) runs.set(key, list);
    list.push(row);
  }
  if (runs.size !== expected.size) throw new Error("Database omitted a timezone sample window");
  return runs;
}

async function compareWindows(query, windows, step, formatters, observe) {
  if (!windows.length) return 0;
  const rows = await query(SAMPLE_SQL, [JSON.stringify(windows), step]);
  const runs = validatedRuns(rows, windows, step);
  let sampleCount = 0;
  for (const window of windows) {
    const changes = runs.get(windowKey(window));
    const offsetAt = formatters.get(window.zone);
    let active = 0;
    let prior;
    for (let at = window.start_at; at <= window.end_at; at += step) {
      if (changes[active + 1]?.at === at) active++;
      const sample = { at, app: offsetAt(at), database: changes[active].seconds };
      observe(window.zone, sample, prior);
      prior = sample;
      sampleCount++;
    }
  }
  return sampleCount;
}

function canonicalTimezoneList() {
  const zones = Intl.supportedValuesOf("timeZone");
  if (!zones.length) throw new Error("Intl returned no supported timezone names");
  return zones;
}

export async function verifyTimezoneParity(query, settings, canonical = canonicalTimezoneList()) {
  const { startAt, days } = settings;
  if (!Number.isSafeInteger(startAt) || startAt % DAY !== 0 ||
      !Number.isSafeInteger(days) || days < 1 || days > MAX_DAYS) {
    throw new Error("Timezone parity requires a bounded UTC day window");
  }
  const inventory = await query(INVENTORY_SQL);
  if (inventory.length !== 1 || !Array.isArray(inventory[0].persisted) || !Array.isArray(inventory[0].recognized) ||
      typeof inventory[0].server_version !== "string" ||
      [...inventory[0].persisted, ...inventory[0].recognized].some((zone) => typeof zone !== "string")) {
    throw new Error("Database returned an invalid timezone inventory");
  }
  const { persisted, recognized, server_version: postgres } = inventory[0];
  const listed = new Set(["UTC", ...canonical]);
  const zones = [...new Set([...listed, ...persisted])].sort();
  const aliases = [...new Set(persisted.filter((zone) => !listed.has(zone)))].sort();
  const databaseZones = new Set(recognized.map((zone) => zone.toLowerCase()));
  const formatters = new Map();
  const unsupportedByApp = [];
  const unsupportedByDatabase = [];
  for (const zone of zones) {
    const formatter = offsetFormatter(zone);
    if (!formatter) unsupportedByApp.push(zone);
    if (!databaseZones.has(zone.toLowerCase())) unsupportedByDatabase.push(zone);
    if (formatter && databaseZones.has(zone.toLowerCase())) formatters.set(zone, formatter);
  }

  const last = startAt + days * DAY - SIX_HOURS;
  const windows = [...formatters.keys()].map((zone) => ({ zone, start_at: startAt, end_at: last }));
  const boundaries = [];
  const mismatches = new Map();
  function recordMismatch(zone, sample, kind) {
    if (sample.app === sample.database) return;
    const entry = mismatches.get(zone) ?? { zone, regular: 0, boundary: 0, first: sample };
    entry[kind]++;
    if (sample.at < entry.first.at) entry.first = sample;
    mismatches.set(zone, entry);
  }
  const regularCount = await compareWindows(query, windows, SIX_HOURS, formatters, (zone, sample, prior) => {
    recordMismatch(zone, sample, "regular");
    if (prior && (prior.app !== sample.app || prior.database !== sample.database)) {
      boundaries.push({ zone, start_at: prior.at, end_at: sample.at });
    }
  });
  const boundaryCount = await compareWindows(query, boundaries, MINUTE, formatters, (zone, sample, prior) => {
    if (prior && sample.at % SIX_HOURS !== 0) recordMismatch(zone, sample, "boundary");
  });
  if (regularCount !== windows.length * days * 4 || boundaryCount !== boundaries.length * (SIX_HOURS / MINUTE + 1)) {
    throw new Error("Timezone sample totals do not match the requested grid");
  }
  const toISO = (at) => new Date(at * 1000).toISOString();
  return {
    ok: windows.length > 0 && !unsupportedByApp.length && !unsupportedByDatabase.length && !mismatches.size,
    runtime: { node: process.version, icu: process.versions.icu ?? null, tzdata: process.versions.tz ?? null, postgres },
    from: toISO(startAt), through: toISO(last), zones: zones.length, comparedZones: windows.length,
    aliases, unsupportedByApp, unsupportedByDatabase,
    regularCount, transitionWindows: boundaries.length, boundaryCount,
    mismatches: [...mismatches.values()].map(({ first, ...entry }) => ({
      ...entry, first: { instant: toISO(first.at), appOffsetSeconds: first.app, dbOffsetSeconds: first.database },
    })).sort((a, b) => a.zone.localeCompare(b.zone)),
  };
}

async function main(args, env) {
  let settings;
  try {
    settings = parseArgs(args);
    const url = new URL(env.TZ_PARITY_DB_URL ?? "");
    if ((url.protocol !== "postgres:" && url.protocol !== "postgresql:") || !url.hostname ||
        url.pathname.length < 2 || ["host", "hostaddr", "port", "dbname", "service"].some((key) => url.searchParams.has(key))) {
      throw new Error();
    }
  } catch {
    console.error("Usage: node scripts/verify-tz-tier-parity.mjs --db-url-env [--from YYYY-MM-DD] [--days 1-732]");
    console.error("Set TZ_PARITY_DB_URL to the trusted, explicitly selected PostgreSQL connection.");
    return 2;
  }
  const { Client } = await import("pg");
  const db = new Client({ connectionString: env.TZ_PARITY_DB_URL, connectionTimeoutMillis: 10_000 });
  try {
    await db.connect();
    await db.query("begin isolation level repeatable read read only");
    await db.query("set local statement_timeout = '90s'");
    const report = await verifyTimezoneParity(async (sql, params) => (await db.query(sql, params)).rows, settings);
    await db.query("rollback");
    console.log(JSON.stringify(report, null, 2));
    return report.ok ? 0 : 1;
  } catch {
    console.error("Timezone parity could not be verified against the selected database.");
    return 2;
  } finally {
    await db.end().catch(() => {});
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2), process.env);
}
