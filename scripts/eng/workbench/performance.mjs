import { readFileSync, statSync } from "node:fs";
import { gunzipSync } from "node:zlib";

const budgetMs = 100;
const maxBytes = 128 * 1024 * 1024;
const confirmations = new Set([
  "calendar.block-confirmation", "calendar.move-confirmation", "calendar.notes-confirmation",
  "dashboard.dismiss-confirmation", "dashboard.restore-confirmation", "session-start.confirmation",
  "session-chart.area-create-confirmation", "session-chart.area-update-confirmation",
]);

function read(file) {
  const info = statSync(file);
  if (!info.isFile() || info.size > maxBytes) throw new Error("Expected a trace file of at most 128 MiB.");
  const bytes = readFileSync(file);
  return (file.endsWith(".gz") ? gunzipSync(bytes, { maxOutputLength: maxBytes }) : bytes).toString("utf8");
}

function parse(text) {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("Invalid timing JSON.");
  }
}

const validTime = value => Number.isFinite(value) && value >= 0;
const ms = value => Math.round(value * 1000) / 1000;

function stats(durations) {
  durations.sort((a, b) => a - b);
  return {
    p95Ms: durations[Math.ceil(durations.length * 0.95) - 1] ?? null,
    misses: durations.filter(duration => duration >= budgetMs).length,
  };
}

function serverStats(file) {
  const groups = new Map();
  for (const line of read(file).split(/\r?\n/).filter(s => s.trim())) {
    const row = parse(line);
    if (row?.event !== "perf_route_timing" || !Array.isArray(row.spans) ||
        row.dropped_spans !== 0 || row.span_count !== row.spans.length) {
      throw new Error("Expected complete Hone perf_route_timing summaries, one per line.");
    }
    for (const entry of row.spans) {
      if (typeof entry?.span !== "string") throw new Error("Invalid span.");
      if (!entry.span.endsWith("confirmation")) continue;
      if (!confirmations.has(entry.span) || !validTime(entry.duration_ms) ||
          !["ok", "threw", "unconfirmed"].includes(entry.outcome)) {
        throw new Error("Invalid or unknown server confirmation.");
      }
      const group = groups.get(entry.span) ?? { ok: [], threw: 0, unconfirmed: 0 };
      if (entry.outcome === "ok") group.ok.push(entry.duration_ms);
      else group[entry.outcome]++;
      groups.set(entry.span, group);
    }
  }
  if (!groups.size) throw new Error("No HON-109 confirmation spans found.");
  return Array.from(groups, ([span, { ok, threw, unconfirmed }]) => ({
    span, confirmed: ok.length, threw, unconfirmed, ...stats(ok),
  }));
}

function slowestPaintBreakdown(events) {
  const slow = events.reduce((a, b) => a.duration >= b.duration ? a : b);
  const paint = slow.timeStamp + slow.duration;
  const samePaint = events.filter(item => Math.abs(item.timeStamp + item.duration - paint) < 0.002);
  const start = Math.min(...samePaint.map(item => item.processingStart));
  const end = Math.max(...samePaint.map(item => item.processingEnd));
  const handler = samePaint.reduce((a, b) =>
    a.processingEnd - a.processingStart >= b.processingEnd - b.processingStart ? a : b);
  return {
    type: /^(pointerdown|pointerup|click|keydown|keyup|keypress|input|beforeinput)$/.test(handler.type)
      ? handler.type : "other",
    atMs: slow.timeStamp, durationMs: slow.duration,
    inputDelayMs: ms(start - slow.timeStamp), processingMs: ms(end - start),
    presentationMs: ms(Math.max(0, paint - end)),
  };
}

export function performance(file, serverFile) {
  const trace = parse(read(file));
  const events = Array.isArray(trace) ? trace : trace?.traceEvents;
  if (!Array.isArray(events)) throw new Error("Expected a Chrome DevTools performance trace.");
  const groups = new Map();
  for (const event of events) {
    if (event?.name !== "EventTiming" || event.ph === "e") continue;
    const data = event.args?.data;
    if (data?.interactionId === 0) continue;
    if (event.ph !== "b" || !Number.isSafeInteger(data?.interactionId) || data.interactionId < 1 ||
        !Number.isSafeInteger(event.pid) || typeof data.frame !== "string" || !data.frame ||
        ![data.timeStamp, data.duration, data.processingStart, data.processingEnd].every(validTime) ||
        data.duration === 0 || data.processingStart < data.timeStamp || data.processingEnd < data.processingStart ||
        data.processingEnd > data.timeStamp + data.duration + 0.002) {
      throw new Error("Incomplete EventTiming record. Export a fresh Chrome trace with processing times.");
    }
    const key = JSON.stringify([event.pid, data.frame, data.interactionId]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(data);
  }
  if (!groups.size) throw new Error("No recorded interactions. Capture a real click or keystroke.");
  const rows = Array.from(groups.values(), slowestPaintBreakdown).sort((a, b) => b.durationMs - a.durationMs);
  return {
    tool: "chrome-devtools", budgetMs, interactions: rows.length, ...stats(rows.map(row => row.durationMs)),
    slowest: rows.slice(0, 10), server: serverFile ? serverStats(serverFile) : null,
  };
}
