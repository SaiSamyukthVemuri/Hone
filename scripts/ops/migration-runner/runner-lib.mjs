#!/usr/bin/env node
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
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

export function gateChecks({ v, mig, transcript, onlineDirs, before, g02, g12 }) {
  const l = dryRunListing(transcript);
  if (l.length !== 1 || l[0] !== mig) return { ok: false, reason: `the dry-run result lists ${l.length ? l.join(" ") : "nothing"}, expected exactly ${mig}` };
  if (onlineDirs.length !== 1) return { ok: false, reason: `expected exactly one online.* read folder, found ${onlineDirs.length}` };
  const bad = prepushCheck({ v, before, g02, g12 });
  if (bad.length) return { ok: false, reason: `production does not match the previous stage's pins: ${bad.join("; ")}` };
  return { ok: true, line: `DRYRUN OK lists exactly ${mig}. ${v}: production is ${before.rows} rows, max ${before.max}, md5 ${before.list_md5}, ${v} absent, catalog_baseline_ok true, every preflight column true` };
}

export function markerStage(marker, runTxt) {
  if (typeof marker !== "string" || !/^(IN-FLIGHT|APPLIED-UNVERIFIED) \S+ /.test(marker)) return null;
  const m = typeof runTxt === "string" ? /\(migrations-stage(\d{4}-b[0-9a-f]{1,8})\.tar\)/.exec(runTxt) : null;
  return m ? m[1] : null;
}

export function readbackGuard({ marker, runTxt, inflight, s }) {
  if (marker === null) return { reconcile: false, refuse: null, line: "no APPLY-STATE marker: read-back only, nothing to reconcile" };
  const fromRun = markerStage(marker, runTxt);
  const rec = typeof inflight === "string" ? /^(\d{4}) (\d{4}-b[0-9a-f]{1,8}) \S+$/.exec(inflight.trim()) : null;
  const fromRunner = rec ? rec[2] : null;
  if (!fromRun && !fromRunner) return { reconcile: false, refuse: "the APPLY-STATE marker's stage cannot be identified (no sealed run record names it and no runner in-flight record exists)" };
  for (const [who, x] of [["the sealed run record of the marker", fromRun], ["the runner's in-flight record", fromRunner]])
    if (x && x !== s) return { reconcile: false, refuse: `the APPLY-STATE marker belongs to ${x} (per ${who}), not ${s}` };
  return { reconcile: true, refuse: null, line: `the APPLY-STATE marker belongs to ${s}` };
}

export const PASS_SUMMARY = "APPLIED+VERIFIED, pins YES";
export function batchSummary(order, results) {
  const got = new Map(results);
  let stopped = null;
  const lines = order.map((v) => {
    const r = got.get(v);
    if (r === undefined) return `  ${v}: NOT RUN${stopped ? ` (the batch stopped at ${stopped})` : " (the run stopped before it)"}`;
    if (!r.startsWith(PASS_SUMMARY) && !stopped) stopped = v;
    return `  ${v}: ${r}`;
  });
  const ok = !stopped && order.every((v) => got.has(v));
  return { lines, ok, stopped, outcome: ok ? "every stage APPLIED+VERIFIED with the sealed pins" : `STOPPED${stopped ? ` at ${stopped}` : ""}. Nothing after the stop ran.` };
}

export const historyKey = (h) => `${h.rows}|${h.max}|${h.list_md5}`;

export function permsPin(pins, history) {
  const states = pins && Array.isArray(pins.states) ? pins.states : [];
  const hit = states.filter((x) => x && x.history === history);
  if (hit.length !== 1 || !hit[0].perms || !/^[0-9a-f]{32}$/.test(hit[0].perms.md5) || !Number.isInteger(hit[0].perms.entries)) return null;
  return hit[0].perms;
}

export function permsCheck(result, pin, history) {
  const r = Array.isArray(result) && result.length === 1 ? result[0] : null;
  const seen = r ? `ALL|${r.entries}|${r.md5}` : "not read";
  const ok = !!r && !!pin && r.md5 === pin.md5 && num(r.entries) === pin.entries;
  return { ok, line: `perms seen ${seen}; pinned for ${history}: ${pin ? `ALL|${pin.entries}|${pin.md5}` : "none"}; equal: ${ok ? "YES" : "NO"}` };
}

export function verdict24h({ order, applied, latest, judge, overall, perms = null }) {
  const pass = !!latest && judge.pass && overall && (perms === null || perms.ok);
  const lines = [];
  for (const v of order) {
    if (!applied.includes(v)) lines.push(`${v}: not applied: no 24-hour read`);
    else if (v === latest)
      lines.push(pass
        ? `${v}: PASS 24-hour read: all ${judge.n} derived checks print ok and the sealed read-back says OVERALL PASS (history and catalog equal its pins)${perms ? "; perms equal the pinned post-batch value" : ""}`
        : `${v}: NOT A PASS (${judge.why}; sealed read-back ${overall ? "said OVERALL PASS" : "did not say OVERALL PASS"}${perms ? `; perms ${perms.ok ? "equal" : "do NOT equal"} the pinned post-batch value` : ""})`);
    else lines.push(pass ? `${v}: covered by ${latest} 24h PASS` : `${v}: NOT A PASS (not covered: the ${latest} 24-hour read did not pass)`);
  }
  return { pass, lines };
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
  gate([v, dir, root, s, mig, until]) {
    const expect = readJson(`${dir}/EXPECT.json`);
    const onlineDirs = readdirSync(root).filter((x) => x.startsWith("online.") && statSync(`${root}/${x}`).isDirectory());
    const res = onlineDirs.length === 1 ? `${root}/${onlineDirs[0]}/results` : "/nonexistent";
    const g = gateChecks({ v, mig, transcript: readFileSync(until, "utf8"), onlineDirs, before: expect.history_before, g02: readJson(`${res}/g02-history-${s}.json`), g12: readJson(`${res}/g12-${s}-preflight-${s}.json`) });
    if (!g.ok) fail(g.reason);
    console.log(`GATE OK ${g.line}`);
  },
  rbguard([root, s]) {
    const read = (f) => { try { return readFileSync(f, "utf8"); } catch { return null; } };
    const marker = read(`${root}/s1-apply/APPLY-STATE`);
    const run = marker && /\brun=(\S+)/.exec(marker);
    const g = readbackGuard({ marker: marker === null ? null : marker.trim(), runTxt: run ? read(`${run[1]}/run.txt`) : null, inflight: read(`${root}/runner-v2/IN-FLIGHT-STAGE`), s });
    if (g.refuse) fail(g.refuse);
    console.log(`RBGUARD ${g.reconcile ? "RECONCILE" : "READONLY"} ${g.line}`);
  },
  summary([stagesFile, resultsFile]) {
    const order = parseStagesManifest(readFileSync(stagesFile, "utf8")).map((x) => x.v);
    let text = "";
    try { text = readFileSync(resultsFile, "utf8"); } catch { text = ""; }
    const results = text.split("\n").filter((l) => /^\d{4}\t/.test(l)).map((l) => [l.slice(0, 4), l.slice(5)]);
    const b = batchSummary(order, results);
    for (const l of b.lines) console.log(l);
    console.log(`OUTCOME ${b.outcome}`);
  },
  "perms-check"([result, pinsFile, dir, which]) {
    const expect = readJson(`${dir}/EXPECT.json`);
    const h = which === "before" ? expect && expect.history_before : expect && expect.history_after;
    if (!h) fail(`EXPECT.json in ${dir} has no history ${which}`);
    const key = historyKey(h);
    const pin = permsPin(readJson(pinsFile), key);
    if (!pin) fail(`no perms value is pinned for history ${key}`);
    const c = permsCheck(readJson(result), pin, key);
    console.log(`PERMS ${c.ok ? "YES" : "NO"} ${c.line}`);
  },
  verdict24h([orderCsv, appliedCsv, latest, jpass, n, overall, permsArg, ...why]) {
    const perms = permsArg === "-" ? null : { ok: permsArg === "1" };
    const v = verdict24h({ order: orderCsv.split(","), applied: appliedCsv ? appliedCsv.split(",") : [], latest, judge: { pass: jpass === "1", n: Number(n), why: why.join(" ") }, overall: overall === "1", perms });
    for (const l of v.lines) console.log(l);
    console.log(`VERDICT ${v.pass ? "PASS" : "NOT-A-PASS"}`);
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
