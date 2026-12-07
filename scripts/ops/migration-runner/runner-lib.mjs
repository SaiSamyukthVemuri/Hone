#!/usr/bin/env node
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const sha256 = (s) => createHash("sha256").update(s).digest("hex");

export function parseStagesManifest(text) {
  const out = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const m = /^STAGE (\d{1,2}) (\d{4}) ((\d{4})-b[0-9a-f]{1,8}) ([0-9a-f]{64})$/.exec(line);
    if (!m) throw new Error(`stages manifest: not a STAGE line: ${line}`);
    const [, n, v, s, sv, seal] = m;
    if (sv !== v) throw new Error(`stages manifest: package ${s} is not a package of ${v}`);
    const prev = out[out.length - 1];
    if (prev && !(Number(n) > prev.n && v !== prev.v)) throw new Error(`stages manifest: stage ${n} (${v}) is not after stage ${prev.n} (${prev.v})`);
    out.push({ n: Number(n), v, s, seal });
  }
  if (out.length === 0) throw new Error("stages manifest: no STAGE line");
  return out;
}

export const batchSeal = (stages) => sha256(stages.map((x) => `${x.v} ${x.s} ${x.seal}\n`).join(""));

export function expectedPhrase(stages) {
  if (stages.length === 1) return `APPLY ${stages[0].v} SEAL ${stages[0].seal}`;
  return `APPLY BATCH ${stages[0].v}-${stages[stages.length - 1].v} SEAL ${batchSeal(stages)}`;
}

export function sealEntries(text) {
  const map = new Map();
  for (const line of text.split("\n")) {
    if (line === "") continue;
    const m = /^([0-9a-f]{64}) {2}(\S+)$/.exec(line);
    if (!m) throw new Error(`seal file: malformed line: ${line}`);
    map.set(m[2], m[1]);
  }
  return map;
}

export function catalogBaselineFromG12(sql) {
  const m = /catalog_baseline_ok: [^\n]*?\(([0-9a-f]{32}), (\d+) entries\)/.exec(sql);
  if (!m) throw new Error("the sealed preflight names no catalog baseline");
  return { md5: m[1], entries: Number(m[2]) };
}

const sameHistory = (a, b) => a && b && Number(a.rows) === Number(b.rows) && a.max === b.max && a.list_md5 === b.list_md5;
const sameCatalog = (a, b) => a && b && a.md5 === b.md5 && Number(a.entries) === Number(b.entries);
const histStr = (h) => `${h.rows}|${h.max}|${h.list_md5}`;
const catStr = (c) => `ALL|${c.entries}|${c.md5}`;

export function chainCheck(metas) {
  const bad = [];
  for (let i = 1; i < metas.length; i++) {
    const p = metas[i - 1], c = metas[i];
    if (!sameHistory(c.expect.history_before, p.expect.history_after))
      bad.push(`${c.v}: its sealed history before (${histStr(c.expect.history_before)}) is not the history after ${p.v} (${histStr(p.expect.history_after)})`);
    if (!sameCatalog(c.g12Baseline, p.catalogAfter))
      bad.push(`${c.v}: the catalog its preflight expects (${catStr(c.g12Baseline)}) is not the catalog measured after ${p.v} (${catStr(p.catalogAfter)})`);
  }
  return bad;
}

const isTrue = (x) => x === true || x === "true" || x === "t";
const isFalse = (x) => x === false || x === "false" || x === "f";
const num = (x) => (typeof x === "number" ? x : typeof x === "string" && /^-?\d+$/.test(x) ? Number(x) : NaN);

export function prepushCheck({ v, before, g02, g12 }) {
  const bad = [];
  if (!Array.isArray(g02) || g02.length !== 1) bad.push("the history read is missing or is not one row");
  else {
    const r = g02[0];
    if (num(r.applied_count) !== Number(before.rows)) bad.push(`rows ${r.applied_count}, expected ${before.rows}`);
    if (r.hosted_max !== before.max) bad.push(`max ${r.hosted_max}, expected ${before.max}`);
    if (r.list_md5 !== before.list_md5) bad.push(`version-list md5 ${r.list_md5}, expected ${before.list_md5}`);
    if (num(r[`rows_${v}`]) !== 0) bad.push(`${v} is already in the history (rows_${v} ${r[`rows_${v}`]})`);
  }
  if (!Array.isArray(g12) || g12.length !== 1) bad.push("the preflight read is missing or is not one row");
  else {
    const r = g12[0];
    if (!isTrue(r.catalog_baseline_ok)) bad.push("catalog_baseline_ok is not true (the catalog fingerprint is not the previous stage's)");
    for (const [k, x] of Object.entries(r)) if (isFalse(x) && k !== "catalog_baseline_ok") bad.push(`preflight ${k} is false`);
  }
  return bad;
}

export function pinsSeen({ v, after, catalog, history, catalogRows }) {
  const h = Array.isArray(history) && history.length === 1 ? history[0] : null;
  const c = Array.isArray(catalogRows) && catalogRows.length === 1 ? catalogRows[0] : null;
  const hs = h ? `applied_count:${h.applied_count} hosted_max:${h.hosted_max} list_md5:${h.list_md5} rows_${v}:${h[`rows_${v}`]}` : "not found";
  const cs = c ? `entries:${c.entries} md5:${c.md5}` : "not found";
  const ok =
    !!h && !!c && num(h.applied_count) === Number(after.rows) && h.hosted_max === after.max && h.list_md5 === after.list_md5 && num(h[`rows_${v}`]) === 1 &&
    num(c.entries) === Number(catalog.entries) && c.md5 === catalog.md5;
  return { ok, line: `history ${hs} | catalog ${cs} | all equal the sealed pins: ${ok ? "YES" : "NO"}` };
}

export function judge24h({ c01, expected }) {
  if (!Array.isArray(c01)) return { pass: false, why: "c01_readback.json missing" };
  const lines = c01.map((x) => (x && typeof x.k === "string" ? x.k : ""));
  const okCount = lines.filter((x) => x.startsWith("ok ")).length;
  const digest = (l) => sha256([...l].sort().join("\n"));
  const same = digest(lines) === digest(expected);
  const pass = lines.length === expected.length && okCount === lines.length && same;
  return { pass, why: `${lines.length} checks, ${okCount} ok, list ${same ? "equals" : "DIFFERS FROM"} the sealed list` };
}

export function due24h(markerIso, nowMs) {
  if (!ISO.test(markerIso)) throw new Error(`not a UTC time: ${markerIso}`);
  const at = Date.parse(markerIso) + 24 * 3600 * 1000;
  return { due: nowMs >= at, dueAt: new Date(at).toISOString().replace(".000Z", "Z") };
}

export function parseReconcileRecord(text) {
  const head = /^reconcile (ALL|NONE) \S+$/m.exec(text);
  const marker = /^marker: (IN-FLIGHT|APPLIED-UNVERIFIED) (\S+) /m.exec(text);
  const ev = /^evidence: (\S+)$/m.exec(text);
  if (!head || !marker || !ev || !ISO.test(marker[2])) throw new Error("not a reconcile record");
  return { cls: head[1], markerWord: marker[1], markerTime: marker[2], evidence: ev[1] };
}

export function latestApplied(order, applied) {
  let last = null;
  for (const v of order) if (applied.has(v)) last = v;
  return last;
}

export function dryRunListing(text) {
  const i = text.lastIndexOf("DRY RUN RESULT");
  if (i < 0) return [];
  return [...new Set(text.slice(i).match(/\b\d{4}_[A-Za-z0-9_]+\.sql\b/g) || [])];
}

const CONF_NOTE = /^NOTE +(\S+\/runner\/stages\/[^/\s]+\.conf) exists and is not part of the pinned set.*$/;
export function collapseInstallerNotes(text) {
  const confs = [];
  const kept = [];
  for (const line of text.split("\n")) {
    const m = CONF_NOTE.exec(line);
    if (m) confs.push(m[1]);
    else kept.push(line);
  }
  if (confs.length) kept.push(`NOTE     ${confs.length} leftover runner/stages/*.conf files from earlier stages are not part of this stage's pinned set: harmless, left in place. The run folder lists them with a printed (never run) ls and rm.`);
  return { text: kept.join("\n"), confs };
}

const PROMPT_KINDS = ["approve", "secret-token", "secret-password", "approve", "secret-token", "secret-password"];
export function parseConfPrompts(conf) {
  const p = [];
  for (const line of conf.split("\n")) {
    const m = /^PROMPT=(approve|secret-token|secret-password)\|(.+)<END>$/.exec(line);
    if (m) p.push({ kind: m[1], text: m[2] });
  }
  if (p.length !== PROMPT_KINDS.length || p.some((x, i) => x.kind !== PROMPT_KINDS[i]))
    throw new Error("the stage conf does not hold the six prompts approve, token, password, approve, token, password");
  return p;
}

const readJson = (f) => { try { const j = JSON.parse(readFileSync(f, "utf8")); return Array.isArray(j) ? j : j && Array.isArray(j.rows) ? j.rows : j; } catch { return null; } };
const fail = (msg) => { console.log(`REFUSE ${msg}`); process.exit(1); };

function stageMeta(dir, st) {
  const expect = readJson(`${dir}/EXPECT.json`);
  const measured = readJson(`${dir}/measured.json`);
  if (!expect || !measured || !measured.catalog_after) fail(`${st.v}: EXPECT.json or measured.json is unreadable`);
  return { v: st.v, expect, catalogAfter: measured.catalog_after, g12Baseline: catalogBaselineFromG12(readFileSync(`${dir}/g12.sql`, "utf8")) };
}

const commands = {
  manifest([file]) {
    const st = parseStagesManifest(readFileSync(file, "utf8"));
    for (const x of st) console.log(`STAGE ${x.n} ${x.v} ${x.s} ${x.seal}`);
    console.log(`BATCH_SEAL ${batchSeal(st)}`);
    console.log(`PHRASE ${expectedPhrase(st)}`);
  },
  "seal-lookup"([file, p]) {
    const s = sealEntries(readFileSync(file, "utf8")).get(p);
    if (!s) fail(`${p} is not listed in the seal`);
    console.log(s);
  },
  chain([file, root]) {
    const st = parseStagesManifest(readFileSync(file, "utf8"));
    const metas = st.map((x) => stageMeta(`${root}/${x.v}`, x));
    for (const m of metas) {
      if (!m.expect.history_before || !m.expect.history_after || typeof m.expect.migration !== "string") fail(`${m.v}: EXPECT.json lacks history or migration`);
    }
    const bad = chainCheck(metas);
    if (bad.length) fail(bad.join("; "));
    for (const m of metas)
      console.log(`CHAIN ${m.v} ${m.expect.migration} before ${histStr(m.expect.history_before)} ${catStr(m.g12Baseline)} after ${histStr(m.expect.history_after)} ${catStr(m.catalogAfter)} include_all ${m.expect.include_all === true}`);
  },
  prepush([v, dir, res, s]) {
    const expect = readJson(`${dir}/EXPECT.json`);
    const bad = prepushCheck({ v, before: expect.history_before, g02: readJson(`${res}/g02-history-${s}.json`), g12: readJson(`${res}/g12-${s}-preflight-${s}.json`) });
    if (bad.length) fail(bad.join("; "));
    const h = expect.history_before;
    console.log(`PREPUSH OK ${v}: production is ${h.rows} rows, max ${h.max}, md5 ${h.list_md5}, ${v} absent, catalog_baseline_ok true, every preflight column true`);
  },
  dryrun([file, mig]) {
    const l = dryRunListing(readFileSync(file, "utf8"));
    if (l.length !== 1 || l[0] !== mig) fail(`the dry-run result lists ${l.length ? l.join(" ") : "nothing"}, expected exactly ${mig}`);
    console.log(`DRYRUN OK lists exactly ${mig}`);
  },
  pins([v, dir, work, s]) {
    const expect = readJson(`${dir}/EXPECT.json`), measured = readJson(`${dir}/measured.json`);
    const r = pinsSeen({ v, after: expect.history_after, catalog: measured.catalog_after, history: readJson(`${work}/results/s1-history-${s}.json`), catalogRows: readJson(`${work}/results/c08_catalog-after.json`) });
    console.log(`PINS ${r.ok ? "YES" : "NO"} ${r.line}`);
    const a = expect.history_after, c = measured.catalog_after;
    console.log(`EXPECTED APPLIED+VERIFIED, OVERALL PASS, ${a.rows} rows, max ${a.max}, ${v} once, md5 ${a.list_md5}, ALL|${c.entries}|${c.md5}`);
  },
  judge24h([v, dir, work, s]) {
    const expected = readJson(`${dir}/expected.json`);
    if (!Array.isArray(expected) || expected.some((x) => typeof x !== "string")) fail(`${v}: the sealed expected list is unreadable`);
    const j = work ? judge24h({ c01: readJson(`${work}/results/c01_readback.json`), expected }) : { pass: false, why: "no results folder: the read stopped before reading" };
    const h = work ? readJson(`${work}/results/s1-history-${s}.json`) : null, k = work ? readJson(`${work}/results/c08_catalog-after.json`) : null;
    const hs = Array.isArray(h) && h[0] ? `history ${h[0].applied_count} rows, max ${h[0].hosted_max}, md5 ${h[0].list_md5}, ${v} rows ${h[0][`rows_${v}`]}` : "history not read";
    const cs = Array.isArray(k) && k[0] ? `catalog ALL|${k[0].entries}|${k[0].md5}` : "catalog not read";
    console.log(`JUDGE ${j.pass ? "PASS" : "FAIL"} ${expected.length} ${j.why}`);
    console.log(`SEEN ${hs}; ${cs}`);
  },
  record([file]) {
    const r = parseReconcileRecord(readFileSync(file, "utf8"));
    console.log(`RECORD ${r.cls} ${r.markerWord} ${r.markerTime} ${r.evidence}`);
  },
  due([t]) {
    const d = due24h(t, Date.now());
    console.log(`DUE ${d.due ? "yes" : "no"} ${d.dueAt}`);
  },
  notes([file]) {
    const r = collapseInstallerNotes(readFileSync(file, "utf8"));
    console.log(r.text);
    for (const c of r.confs) console.log(`LEFTOVER-CONF ${c}`);
  },
  prompts([file]) {
    for (const p of parseConfPrompts(readFileSync(file, "utf8"))) console.log(`${p.kind}|${p.text}`);
  },
};

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [cmd, ...args] = process.argv.slice(2);
  if (!commands[cmd]) fail(`unknown command ${cmd ?? ""}`);
  try { commands[cmd](args); } catch (e) { fail(e.message); }
}
