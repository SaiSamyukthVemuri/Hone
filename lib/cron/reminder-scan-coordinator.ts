import "server-only";
import { randomUUID } from "node:crypto";
import { Redis } from "@upstash/redis";
import { reminderWindowIso } from "./reminder-schedule";
import { smsReminderScanWindowIso } from "@/lib/sms/reminder-quiet-hours";

export const REMINDER_SCAN_PASSES = ["email24h", "email2h", "sms24h", "sms2h"] as const;
export type ReminderScanPass = (typeof REMINDER_SCAN_PASSES)[number];
export const REMINDER_SCAN_TTL_SECONDS = 3 * 60 * 60;
export const REMINDER_SCAN_LEASE_SECONDS = 120;
export const REMINDER_SCAN_MAX_CANDIDATES = 1000;
export const REMINDER_SCAN_MAX_QUERIES = 40;
export const REMINDER_SCAN_CONCURRENCY = 8;
const PAGE_SIZE = 50;
const RETRY_PAGE_SIZE = 10;
const RETRY_BACKOFF_MS = 250;
export const REMINDER_SCAN_ATTEMPTS_PER_PASS = 250;
export type ReminderScanLimits = { maxCandidates: number; maxQueries: number; attemptsPerPass: number; concurrency: number };
export const REMINDER_SCAN_LIMITS: ReminderScanLimits = {
  maxCandidates: REMINDER_SCAN_MAX_CANDIDATES,
  maxQueries: REMINDER_SCAN_MAX_QUERIES,
  attemptsPerPass: REMINDER_SCAN_ATTEMPTS_PER_PASS,
  concurrency: REMINDER_SCAN_CONCURRENCY,
};
const MAX_PASS_BYTES = 448;
const MAX_ROTATION_BYTES = 256;
const PREFIX = "reminder_scan:v1:";
const LOCK = `${PREFIX}lock`;
const ROTATION = `${PREFIX}rotation`;
const checkpointKey = (pass: ReminderScanPass) => `${PREFIX}checkpoint:${pass}`;

export type ReminderScanCursor = { startsAt: string; id: string };
type Checkpoint = {
  version: 1;
  pass: ReminderScanPass;
  createdAt: number;
  expiresAt: number;
  lower: string;
  upper: string;
  after: ReminderScanCursor | null;
  complete: boolean;
};
type Rotation = { version: 1; next: ReminderScanPass; known: ReminderScanPass[] };
export type ReminderScanRedis = {
  set(key: string, value: string, opts: { nx: true; ex: number }): Promise<unknown>;
  eval(script: string, keys: string[], args: (string | number)[]): Promise<unknown>;
};

const READ = "if redis.call('get', KEYS[1]) ~= ARGV[1] then return {0,''} end; return {1,redis.call('get',KEYS[2]) or ''}";
const RENEW = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('expire',KEYS[1],ARGV[2]) else return 0 end";
const RELEASE = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del',KEYS[1]) else return 0 end";
const SAVE = "if redis.call('get', KEYS[1]) ~= ARGV[1] then return 0 end; redis.call('set',KEYS[2],ARGV[2]); redis.call('pexpireat',KEYS[2],ARGV[3]); if redis.call('exists',KEYS[2]) == 0 then return 0 end; redis.call('set',KEYS[3],ARGV[4],'EX',ARGV[5]); redis.call('expire',KEYS[1],ARGV[6]); return 1";
const yes = (v: unknown) => v === 1 || v === "1";
const passIsValid = (v: unknown): v is ReminderScanPass => typeof v === "string" && (REMINDER_SCAN_PASSES as readonly string[]).includes(v);
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const ISO_TIME = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2})$/;
const validTime = (v: unknown): v is string => typeof v === "string" && ISO_TIME.test(v) && Number.isFinite(Date.parse(v));
function micros(value: string): bigint {
  const match = ISO_TIME.exec(value)!;
  return BigInt(Date.parse(`${match[1]}${match[3]}`)) * 1000n + BigInt((match[2] ?? "").padEnd(6, "0"));
}
function cursorIsValid(v: unknown): v is ReminderScanCursor {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const r = v as Record<string, unknown>;
  return Object.keys(r).length === 2 && validTime(r.startsAt) && typeof r.id === "string" && UUID.test(r.id);
}
const DIAGNOSTIC_SQLSTATES = new Set([
  "08000", "08001", "08003", "08004", "08006", "08007", "08P01",
  "22000", "22007", "22008", "23502", "23503", "23505", "23514",
  "25001", "25P02", "28000", "28P01", "40001", "40P01", "42501",
  "42601", "42703", "42P01", "53300", "53400", "55P03", "57014",
  "57P01", "57P02", "57P03", "58000", "XX000",
]);
function diagnosticSqlState(value: unknown): string | undefined {
  return typeof value === "string" && DIAGNOSTIC_SQLSTATES.has(value) ? value : undefined;
}
class ScanTimeout extends Error { constructor() { super("Reminder scan step timed out"); } }
class InvalidCheckpoint extends Error { constructor() { super("Reminder scan checkpoint invalid"); } }
export class ReminderScanReadFailure extends Error {
  readonly sqlState: string | undefined;
  readonly hasQueryErrorCode: boolean;
  constructor(code: unknown, readonly timedOut: boolean) {
    super("Reminder candidate read failed");
    this.sqlState = diagnosticSqlState(code);
    this.hasQueryErrorCode = code !== undefined && code !== null && code !== "";
  }
}
function isReadTimeout(error: unknown): boolean {
  try {
    return error instanceof ScanTimeout || (error instanceof ReminderScanReadFailure
      && error.hasQueryErrorCode === false && error.sqlState === undefined && error.timedOut === true);
  }
  catch { return false; }
}
function caughtSqlState(error: unknown): string | undefined {
  try {
    if (error instanceof ReminderScanReadFailure) return diagnosticSqlState(error.sqlState);
    return error !== null && typeof error === "object"
      ? diagnosticSqlState((error as { code?: unknown }).code) : undefined;
  } catch { return undefined; }
}
function decode(v: unknown): unknown {
  try { return typeof v === "string" ? JSON.parse(v) : v; }
  catch { throw new InvalidCheckpoint(); }
}
function checkpointIsValid(v: unknown): v is Checkpoint {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const r = v as Record<string, unknown>;
  return Object.keys(r).sort().join(",") === "after,complete,createdAt,expiresAt,lower,pass,upper,version" && r.version === 1 && passIsValid(r.pass) &&
    Number.isSafeInteger(r.createdAt) && Number.isSafeInteger(r.expiresAt) &&
    Number(r.expiresAt) - Number(r.createdAt) === REMINDER_SCAN_TTL_SECONDS * 1000 &&
    validTime(r.lower) && validTime(r.upper) && (r.after === null || cursorIsValid(r.after)) &&
    typeof r.complete === "boolean" && (!r.complete || r.after === null) &&
    (r.complete || micros(r.lower) <= micros(r.upper)) &&
    (r.after === null || micros(r.after.startsAt) <= micros(r.upper));
}
function rotationIsValid(v: unknown): v is Rotation {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const r = v as Record<string, unknown>;
  return Object.keys(r).sort().join(",") === "known,next,version" && r.version === 1 && passIsValid(r.next) &&
    Array.isArray(r.known) && r.known.length <= 4 && r.known.every(passIsValid) && new Set(r.known).size === r.known.length;
}

async function bounded<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new ScanTimeout()), 1000); });
  try { return await Promise.race([work, timeout]); } finally { clearTimeout(timer); }
}

export function createReminderScanCoordinator(redis: ReminderScanRedis | null, newToken: () => string = randomUUID) {
  async function read(token: string, key: string): Promise<unknown> {
    if (!redis) throw new Error("scan coordination unavailable");
    const r = await bounded(redis.eval(READ, [LOCK, key], [token]));
    if (!Array.isArray(r) || !yes(r[0])) throw new Error("scan ownership lost");
    return r[1] === "" || r[1] == null ? null : decode(r[1]);
  }
  return {
    async acquire(): Promise<string | null> {
      if (!redis) return null;
      const token = newToken();
      try { return await bounded(redis.set(LOCK, token, { nx: true, ex: REMINDER_SCAN_LEASE_SECONDS })) === "OK" ? token : null; } catch { return null; }
    },
    async rotation(token: string): Promise<Rotation & { missing?: true }> {
      const raw = await read(token, ROTATION);
      if (raw === null) return { version: 1, next: "email24h", known: [], missing: true };
      if (!rotationIsValid(raw)) throw new InvalidCheckpoint();
      return raw;
    },
    async checkpoint(token: string, pass: ReminderScanPass): Promise<Checkpoint | null> {
      if (!passIsValid(pass)) throw new InvalidCheckpoint();
      const raw = await read(token, checkpointKey(pass));
      if (raw === null) return null;
      if (!checkpointIsValid(raw) || raw.pass !== pass) throw new InvalidCheckpoint();
      return raw;
    },
    async renew(token: string): Promise<boolean> {
      if (!redis) return false;
      try { return yes(await bounded(redis.eval(RENEW, [LOCK], [token, REMINDER_SCAN_LEASE_SECONDS]))); } catch { return false; }
    },
    async save(token: string, pass: ReminderScanPass, checkpoint: Checkpoint, rotation: Rotation, now: number): Promise<boolean> {
      if (!redis || !passIsValid(pass) || !Number.isSafeInteger(now) || !checkpointIsValid(checkpoint) || checkpoint.pass !== pass || !rotationIsValid(rotation) || !rotation.known.includes(pass) || checkpoint.createdAt > now) return false;
      const ttl = Math.min(REMINDER_SCAN_TTL_SECONDS, Math.floor((checkpoint.expiresAt - now) / 1000));
      const value = JSON.stringify(checkpoint);
      if (ttl < 1 || Buffer.byteLength(value) > MAX_PASS_BYTES || Buffer.byteLength(JSON.stringify(rotation)) > MAX_ROTATION_BYTES) return false;
      try {
        return yes(await bounded(redis.eval(SAVE, [LOCK, checkpointKey(pass), ROTATION],
          [token, value, checkpoint.expiresAt, JSON.stringify(rotation), REMINDER_SCAN_TTL_SECONDS, REMINDER_SCAN_LEASE_SECONDS])));
      } catch { return false; }
    },
    async release(token: string): Promise<void> {
      try { if (redis) await bounded(redis.eval(RELEASE, [LOCK], [token])); } catch { }
    },
  };
}

type Coordinator = ReturnType<typeof createReminderScanCoordinator>;
type Candidate = { id: string; starts_at: string };
type Window = { startIso: string; endIso: string };
type Handling = { kind: "processed" | "skipped" | "claim_unavailable"; attempted: boolean };
type ScanFailureStage = "acquire" | "rotation" | "checkpoint" | "renew" | "save" | "read" | "validate" | "handler";
type ScanFailureCategory = "read_timeout" | "rejected_query" | "invalid_row" | "handler_error" | "invalid_handler_result" | "claim_unavailable" | "coordination_unavailable" | "coordination_error" | "coordination_timeout" | "checkpoint_invalid";
type BatchResult = {
  kind: "complete" | "partial" | "unavailable";
  reason: "complete" | "work_budget" | "deadline" | "checkpoint_reset" | "coverage_unconfirmed" | "pass_held" | "coordination" | "read_or_handler" | "claim_unavailable";
  scanned: number;
  attempted: number;
  queries: number;
  coverageUnconfirmed: boolean;
  heldPasses?: ReminderScanPass[];
  readRetry?: { attempted: boolean; recovered: boolean; timeouts: 1 | 2 };
  failure?: { stage: ScanFailureStage; category: ScanFailureCategory; sqlState?: string };
};
function currentWindow(pass: ReminderScanPass, now: number): Window {
  const kind = pass.endsWith("24h") ? "24h" : "2h";
  return pass.startsWith("sms") ? smsReminderScanWindowIso(kind, now) : reminderWindowIso(kind, now);
}
function compare(a: ReminderScanCursor, b: ReminderScanCursor): number {
  const left = micros(a.startsAt), right = micros(b.startsAt);
  return left === right ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : left < right ? -1 : 1;
}

export async function runReminderScanBatch<T extends Candidate>(ports: {
  coordinator: Coordinator;
  readPage: (pass: ReminderScanPass, query: Window & { after: ReminderScanCursor | null; limit: number }, signal: AbortSignal) => Promise<readonly T[]>;
  handle: (pass: ReminderScanPass, candidate: T, window: Window, deadline: number) => Promise<Handling>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  held?: ReadonlySet<ReminderScanPass>;
  fresh?: ReadonlySet<ReminderScanPass>;
  limits?: Partial<ReminderScanLimits>;
}): Promise<BatchResult> {
  const { maxCandidates, maxQueries, attemptsPerPass, concurrency } = { ...REMINDER_SCAN_LIMITS, ...ports.limits };
  const now = ports.now ?? Date.now;
  const sleep = ports.sleep ?? ((ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); }));
  const deadline = now() + 45_000;
  const result: BatchResult = { kind: "partial", reason: "work_budget", scanned: 0, attempted: 0, queries: 0, coverageUnconfirmed: false };
  let stage: ScanFailureStage = "acquire";
  const unavailable = (reason: BatchResult["reason"], category: ScanFailureCategory, error?: unknown): BatchResult => {
    const sqlState = caughtSqlState(error);
    return { ...result, kind: "unavailable", reason,
      failure: { stage, category, ...(sqlState ? { sqlState } : {}) } };
  };
  const token = await ports.coordinator.acquire();
  if (!token) return unavailable("coordination", "coordination_unavailable");
  const finish = (kind: BatchResult["kind"], reason: BatchResult["reason"]) => ({ ...result, kind, reason });
  const save = (pass: ReminderScanPass, state: Checkpoint, rotation: Rotation) => {
    stage = "save";
    return ports.coordinator.save(token, pass, state, rotation, now());
  };
  const states = new Map<ReminderScanPass, Checkpoint>();
  const done = new Set<ReminderScanPass>();
  const attempts = new Map<ReminderScanPass, number>();
  try {
    stage = "rotation";
    const { missing, ...rotation } = await ports.coordinator.rotation(token);
    if (missing) result.coverageUnconfirmed = true;
    let index = REMINDER_SCAN_PASSES.indexOf(rotation.next);
    while (done.size < 4 && result.scanned < maxCandidates && result.queries < maxQueries) {
      if (now() + 20_000 >= deadline) return finish("partial", "deadline");
      const pass = REMINDER_SCAN_PASSES[index];
      index = (index + 1) % 4;
      if (done.has(pass)) continue;
      if (ports.held?.has(pass)) {
        done.add(pass);
        (result.heldPasses ??= []).push(pass);
        continue;
      }
      stage = "renew";
      if (!await ports.coordinator.renew(token)) return unavailable("coordination", "coordination_unavailable");
      let pageNow = now();
      let state = states.get(pass);
      if (!state) {
        stage = "checkpoint";
        const fresh = ports.fresh?.has(pass) ?? false;
        const saved = fresh ? null : await ports.coordinator.checkpoint(token, pass);
        if (saved && !rotation.known.includes(pass)) return unavailable("coordination", "checkpoint_invalid");
        if (saved && saved.createdAt > now()) return unavailable("coordination", "checkpoint_invalid");
        const reset = !saved || saved.expiresAt <= now();
        const createdAt = pageNow = now();
        const initialWindow = currentWindow(pass, createdAt);
        state = saved && !saved.complete && !reset ? { ...saved, after: saved.after && { ...saved.after } } : {
          version: 1, pass, createdAt, expiresAt: createdAt + REMINDER_SCAN_TTL_SECONDS * 1000,
          lower: initialWindow.startIso, upper: initialWindow.endIso, after: null, complete: false,
        };
        states.set(pass, state);
        if (reset && !fresh && rotation.known.includes(pass)) {
          result.coverageUnconfirmed = true;
          rotation.next = REMINDER_SCAN_PASSES[index];
          if (!await save(pass, state, rotation)) return unavailable("coordination", "coordination_unavailable");
          return finish("partial", "checkpoint_reset");
        }
      }
      const window = currentWindow(pass, pageNow);
      if (!rotation.known.includes(pass)) rotation.known.push(pass);
      rotation.next = REMINDER_SCAN_PASSES[index];
      const coveredThrough = state.after && micros(state.after.startsAt) > micros(state.lower) ? state.after.startsAt : state.lower;
      if (micros(window.startIso) > micros(coveredThrough)) {
        result.coverageUnconfirmed = true;
        state.lower = window.startIso;
      }
      if (micros(window.endIso) > micros(state.upper)) state.upper = window.endIso;
      const endIso = window.endIso;
      let limit = Math.min(PAGE_SIZE, maxCandidates - result.scanned);
      let query = { startIso: window.startIso, endIso, after: state.after, limit };
      result.queries++;
      stage = "read";
      let rows: readonly T[];
      try {
        rows = Date.parse(endIso) < Date.parse(window.startIso) ? [] : await bounded(ports.readPage(pass, query, AbortSignal.timeout(1000)));
      } catch (error) {
        if (!isReadTimeout(error)) throw error;
        if (result.readRetry) { result.readRetry.timeouts = 2; throw error; }
        result.readRetry = { attempted: false, recovered: false, timeouts: 1 };
        if (result.queries >= maxQueries || now() + 22_000 >= deadline) throw error;
        stage = "renew";
        if (!await ports.coordinator.renew(token)) return unavailable("coordination", "coordination_unavailable");
        await sleep(RETRY_BACKOFF_MS);
        stage = "read";
        if (now() + 21_000 >= deadline) throw error;
        limit = Math.min(limit, RETRY_PAGE_SIZE);
        query = { ...query, limit };
        result.queries++;
        result.readRetry.attempted = true;
        try {
          rows = await bounded(ports.readPage(pass, query, AbortSignal.timeout(1000)));
          result.readRetry.recovered = true;
        } catch (retryError) {
          if (isReadTimeout(retryError)) result.readRetry.timeouts = 2;
          throw retryError;
        }
      }
      stage = "validate";
      if (!Array.isArray(rows) || rows.length > limit) return unavailable("read_or_handler", "invalid_row");
      let exhausted = rows.length < limit;
      let next = 0;
      let stop: "claim_unavailable" | null = null;
      while (next < rows.length && !stop) {
        stage = "validate";
        if (now() + 20_000 >= deadline) { exhausted = false; break; }
        const room = attemptsPerPass - (attempts.get(pass) ?? 0);
        const wave: Array<{ candidate: T; cursor: ReminderScanCursor; window: Window; inWindow: boolean }> = [];
        while (next < rows.length && wave.length < Math.min(Math.max(1, concurrency), room)) {
          const candidate = rows[next++];
          const cursor = { startsAt: candidate.starts_at, id: candidate.id };
          const previous = wave.at(-1)?.cursor ?? state.after;
          if (!cursorIsValid(cursor) || (previous && compare(cursor, previous) <= 0)) return unavailable("read_or_handler", "invalid_row");
          if (micros(cursor.startsAt) < micros(query.startIso) || micros(cursor.startsAt) > micros(query.endIso)) return unavailable("read_or_handler", "invalid_row");
          const freshWindow = currentWindow(pass, now());
          const inWindow = micros(candidate.starts_at) >= micros(freshWindow.startIso) && micros(candidate.starts_at) <= micros(freshWindow.endIso);
          if (!inWindow) { result.coverageUnconfirmed = true; state.lower = freshWindow.startIso; }
          wave.push({ candidate, cursor, window: freshWindow, inWindow });
        }
        stage = "handler";
        const settled = await Promise.allSettled(wave.map((w) => w.inWindow
          ? ports.handle(pass, w.candidate, w.window, deadline)
          : Promise.resolve({ kind: "skipped" as const, attempted: false })));
        const rejected = settled.find((r): r is PromiseRejectedResult => r.status === "rejected");
        for (const r of settled) {
          if (r.status === "fulfilled" && r.value?.attempted === true) {
            result.attempted++;
            attempts.set(pass, (attempts.get(pass) ?? 0) + 1);
          }
        }
        for (let i = 0; i < wave.length; i++) {
          const r = settled[i];
          if (r.status === "rejected") break;
          const outcome = r.value;
          if (!outcome || !["processed", "skipped", "claim_unavailable"].includes(outcome.kind) || typeof outcome.attempted !== "boolean" || (outcome.kind === "claim_unavailable" && outcome.attempted)) return unavailable("read_or_handler", "invalid_handler_result");
          result.scanned++;
          if (outcome.kind === "claim_unavailable") { stop = "claim_unavailable"; break; }
          state.after = wave[i].cursor;
        }
        if (rejected) throw rejected.reason;
        if (stop) {
          if (!await save(pass, state, rotation)) return unavailable("coordination", "coordination_unavailable");
          stage = "handler";
          return unavailable("claim_unavailable", "claim_unavailable");
        }
        if ((attempts.get(pass) ?? 0) >= attemptsPerPass) {
          exhausted = false;
          done.add(pass);
          break;
        }
      }
      if (micros(state.lower) > micros(state.upper)) exhausted = true;
      if (exhausted) { state.complete = true; state.after = null; done.add(pass); }
      if (!await save(pass, state, rotation)) return unavailable("coordination", "coordination_unavailable");
    }
    if (result.heldPasses) return finish("partial", "pass_held");
    if (result.coverageUnconfirmed) return finish("partial", "coverage_unconfirmed");
    return [...states.values()].every((s) => s.complete) && done.size === 4 ? finish("complete", "complete") : result;
  } catch (error) {
    let category: ScanFailureCategory = stage === "read" ? "rejected_query"
      : stage === "handler" ? "handler_error"
      : stage === "validate" ? "invalid_row" : "coordination_error";
    try {
      category = stage === "read"
        ? isReadTimeout(error) ? "read_timeout" : "rejected_query"
        : stage === "handler" ? "handler_error"
        : stage === "validate" ? "invalid_row"
        : error instanceof InvalidCheckpoint ? "checkpoint_invalid"
        : error instanceof ScanTimeout ? "coordination_timeout" : "coordination_error";
    } catch { }
    return unavailable("read_or_handler", category, error);
  } finally {
    await ports.coordinator.release(token);
  }
}

export function createUpstashReminderScanCoordinator() {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return createReminderScanCoordinator(null);
  try {
    const redis = new Redis({ url, token });
    return createReminderScanCoordinator({
      set: (key, value, opts) => redis.set(key, value, opts),
      eval: (script, keys, args) => redis.eval(script, keys, args),
    });
  } catch { return createReminderScanCoordinator(null); }
}
