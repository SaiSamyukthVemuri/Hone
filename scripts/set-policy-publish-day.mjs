#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CORRECTED_DAY, existingAccountsDay, mixedUpWith, POLICY_CORRECTED_ON, POLICY_PUBLISHED_ON } from "../lib/legal/policy-dates.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SNAPSHOT = "supabase/schema-snapshot.json";
const USAGE = `node scripts/set-policy-publish-day.mjs YYYY-MM-DD   (the day the new Terms and Privacy pages go live, Toronto time)
   or: node scripts/set-policy-publish-day.mjs --same-as <tested commit>   (after the commit: only the day differs, so that commit's full run still counts)
   or: node scripts/set-policy-publish-day.mjs --before-merge   (after git fetch: the corrected pages are in main, with the words kept here)`;
const DATES_FILE = "lib/legal/policy-dates.ts";
const PAGE_DAY = /(export const POLICY_PUBLISHED_ON: string = ")[^"]*(";)/g;
const CORRECTION = /(export const CORRECTED_DAY: string = ")\d{4}-\d{2}-\d{2}(";)/g;
const SAVED_DAY = /(as \$\$ select ')(?:draft-)?\d{4}-\d{2}-\d{2}('::text \$\$;)/g;

function replaceExactly(source, pattern, day, times, name) {
  if ([...source.matchAll(pattern)].length !== times) throw new Error(`${name}: expected ${times} publish day(s), so nothing was changed.`);
  return source.replace(pattern, (_all, before, after) => before + day + after);
}

export function planPublishDay({ day, today, pending, pages, migration }) {
  if (existingAccountsDay(day) === null) throw new Error(`Not a real day. ${USAGE}`);
  if (day < today) throw new Error(`${day} has passed (today is ${today} in Toronto). A version is never dated back.`);
  const mixed = mixedUpWith(day);
  if (mixed) throw new Error(mixed);
  if (!pending) throw new Error("Migration 0596 is applied and must not change. A new publish day needs a new migration.");
  return {
    pages: replaceExactly(pages, PAGE_DAY, day, 1, DATES_FILE),
    migration: migration === null ? null : replaceExactly(migration, SAVED_DAY, day, 2, "0596"),
  };
}

const theDay = (text, pattern) => [...text.matchAll(pattern)].map((found) => found[0].replace(/^.*?"|^.*?'|["'].*$/g, ""));
const without = {
  [DATES_FILE]: (text) => text.replace(PAGE_DAY, "$1$2").replace(CORRECTION, "$1$2"),
  "0596": (text) => text.replace(SAVED_DAY, "$1$2"),
  [SNAPSHOT]: (text) => text.replace(/("sha256": ")[0-9a-f]{64}(")/, "$1$2"),
};

// Constraint: a draft takes other paths than a published text, so a run on a draft never counts for a published one.
export function onlyTheDayDiffers(files) {
  for (const { file, tested, now } of files) {
    const name = path.basename(file).startsWith("0596_") && file.startsWith("supabase/migrations/") ? "0596" : file;
    if (!Object.hasOwn(without, name) || without[name](tested) !== without[name](now)) return `${file} differs in more than the publish day.`;
    if (name === DATES_FILE && [tested, now].some((text) => existingAccountsDay(theDay(text, PAGE_DAY)[0]) === null)) return "One of the two is a draft, so the run does not count.";
  }
  return null;
}

const words = (page) =>
  page.slice(page.indexOf("<PolicyLayout")).replace(/<PreviousVersionNote[^>]*\/>/, "").replace(/\{(?:LAST_UPDATED|POLICY_CORRECTED_ON|EFFECTIVE_DATE)\}|"May 22, 2026"/g, "#")
    .replaceAll(`"${POLICY_CORRECTED_ON}"`, "#").replaceAll(POLICY_CORRECTED_ON, "#").replace(/\s+/g, "");

// Constraint: the new note says "the version of November 22, corrected on ..."; that is only true once main has shown those words.
export function correctionMissing(pages) {
  for (const { name, main, kept } of pages) {
    if (!main.includes(POLICY_CORRECTED_ON)) return `${name}: main does not have the correction of ${CORRECTED_DAY} yet. Release it first.`;
    if (words(main) !== words(kept)) return `${name}: main has other words than the version kept here.`;
  }
  return null;
}

function beforeMerge() {
  const main = (file) => execFileSync("git", ["show", "origin/main:" + file], { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const refusal = mixedUpWith(POLICY_PUBLISHED_ON) ?? correctionMissing(["terms", "privacy"].map((name) => ({ name, main: main(`app/${name}/page.tsx`), kept: readFileSync(path.join(ROOT, `app/${name}/2026-11-22-corrected/page.tsx`), "utf8") })));
  if (refusal) throw new Error("STOP. " + refusal);
  console.log("ok: main shows the correction, word for word the version kept here, and the new version has its own name and address.");
}

function sameAs(tested) {
  if (!/^[0-9a-f]{7,40}$/.test(tested)) throw new Error(USAGE);
  const git = (...args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (git("status", "--porcelain")) throw new Error("Commit first: the files here are not the ones of the commit.");
  const names = git("diff", "--name-only", "--no-renames", tested, "HEAD").split("\n").filter(Boolean);
  const text = (commit, file) => {
    try {
      return git("show", commit + ":" + file);
    } catch {
      return "";
    }
  };
  const refusal = onlyTheDayDiffers(names.map((file) => ({ file, tested: text(tested, file), now: text("HEAD", file) })));
  if (refusal) throw new Error(`NOT THE SAME: ${refusal} It needs its own full run.`);
  execFileSync(process.execPath, ["scripts/schema-snapshot.mjs"], { cwd: ROOT });
  console.log(`SAME: ${names.length === 0 ? "no file differs" : "only the publish day differs"}, so the full run of ${tested} counts for this commit too.`);
}

function main() {
  if (process.argv[2] === "--before-merge") return beforeMerge();
  if (process.argv[2] === "--same-as") return sameAs(process.argv[3] ?? "");
  const day = process.argv[2] ?? "";
  const folder = path.join(ROOT, "supabase/migrations");
  // Constraint: 0596 comes in a release of its own after the pages, so the pages release has no such file.
  const saved = readdirSync(folder).find((name) => name.startsWith("0596_"));
  const file = saved && path.join(folder, saved);
  const pagesFile = path.join(ROOT, DATES_FILE);
  const node = (...args) => execFileSync(process.execPath, args, { cwd: ROOT, encoding: "utf8" });
  const state = JSON.parse(node("scripts/migration-state.mjs", "--json"));
  const next = planPublishDay({
    day,
    today: new Intl.DateTimeFormat("en-CA", { timeZone: "America/Toronto" }).format(new Date()),
    pending: !file || state.pending_migrations.includes("0596"),
    pages: readFileSync(pagesFile, "utf8"),
    migration: file ? readFileSync(file, "utf8") : null,
  });
  writeFileSync(pagesFile, next.pages);
  if (file) writeFileSync(file, next.migration);
  node("scripts/schema-snapshot.mjs", "--write");
  console.log(file ? `Publish day ${day}: the pages, 0596 and the schema snapshot are set.` : `Publish day ${day}: the pages are set. 0596 is not in this checkout: run this again with the same day where it is.`);
  console.log(file ? "Commit the changed files, then build the 0596 package again: its files changed." : "Commit the changed file.");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
