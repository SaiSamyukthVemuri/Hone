#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CORRECTED_DAY, existingAccountsDay, mixedUpWith, POLICY_CORRECTED_ON, POLICY_PUBLISHED_ON } from "../lib/legal/policy-dates.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SNAPSHOT = "supabase/schema-snapshot.json";
const USAGE = `node scripts/set-policy-publish-day.mjs YYYY-MM-DD   (the day the new Terms and Privacy pages go live, Toronto time)
   or: node scripts/set-policy-publish-day.mjs --privacy YYYY-MM-DD   (the later day the Privacy Policy and the SMS Terms go live with texting)
   or: node scripts/set-policy-publish-day.mjs --privacy-check   (on the release day, before the apply and again before the merge: that day is today)
   or: node scripts/set-policy-publish-day.mjs --same-as <tested commit>   (after the commit: only the day differs, so that commit's full run still counts)
   or: node scripts/set-policy-publish-day.mjs --before-merge   (after git fetch: the corrected pages are in main, with the words kept here)`;
const DATES_FILE = "lib/legal/policy-dates.ts";
const PAGE_DAY = /(export const POLICY_PUBLISHED_ON: string = ")[^"]*(";)/g;
const CORRECTION = /(export const CORRECTED_DAY: string = ")\d{4}-\d{2}-\d{2}(";)/g;
const PRIVACY_DAY = /(export const PRIVACY_PUBLISHED_ON: string = ")[^"]*(";)/g;
const SAVED_PRIVACY = {
  terms: /(v_terms_day constant text := ')(?:draft-)?\d{4}-\d{2}-\d{2}(';)/g,
  texting: /(v_texting_day constant text := ')(?:draft-)?\d{4}-\d{2}-\d{2}(';)/g,
};
const SAVED_DAY = /(as \$\$ select ')(?:draft-)?\d{4}-\d{2}-\d{2}('::text \$\$;)/g;

function replaceExactly(source, pattern, day, times, name) {
  if ([...source.matchAll(pattern)].length !== times) throw new Error(`${name}: expected ${times} publish day(s), so nothing was changed.`);
  return source.replace(pattern, (_all, before, after) => before + day + after);
}

export function planPublishDay({ day, today, pending, pages, migration }) {
  const hold = existingAccountsDay(day);
  if (hold === null) throw new Error(`Not a real day. ${USAGE}`);
  if (day < today) throw new Error(`${day} has passed (today is ${today} in Toronto). A version is never dated back.`);
  const mixed = mixedUpWith(day);
  if (mixed) throw new Error(mixed);
  if (!pending) throw new Error("Migration 0596 is applied and must not change. A new publish day needs a new migration.");
  return {
    hold,
    pages: replaceExactly(pages, PAGE_DAY, day, 1, DATES_FILE),
    migration: replaceExactly(migration, SAVED_DAY, day, 2, "0596"),
  };
}

// Constraint: 0664 names both days, so the day of the Terms is taken from the pages and never typed twice.
export function planPrivacyDay({ day, today, pending, pages, migration, rollback }) {
  const hold = existingAccountsDay(day);
  if (hold === null) throw new Error(`Not a real day. ${USAGE}`);
  if (day < today) throw new Error(`${day} has passed (today is ${today} in Toronto). A version is never dated back.`);
  if (!pending) throw new Error("Migration 0664 is applied and must not change. A new publish day needs a new migration.");
  const terms = theDay(pages, PAGE_DAY)[0];
  if (existingAccountsDay(terms) === null) throw new Error("The Terms have no publish day yet. Set it first.");
  if (day <= terms) throw new Error(`The Terms were published on ${terms}. This day must be later, or a saved day would not tell the two texts apart.`);
  return {
    hold,
    pages: replaceExactly(pages, PRIVACY_DAY, day, 1, DATES_FILE),
    migration: replaceExactly(replaceExactly(migration, SAVED_PRIVACY.terms, terms, 2, "0664"), SAVED_PRIVACY.texting, day, 2, "0664"),
    rollback: replaceExactly(rollback, SAVED_DAY, terms, 1, "0664 rollback"),
  };
}

const theDay = (text, pattern) => [...text.matchAll(pattern)].map((found) => found[0].replace(/^.*?"|^.*?'|["'].*$/g, ""));
const without = {
  [DATES_FILE]: (text) => text.replace(PAGE_DAY, "$1$2").replace(PRIVACY_DAY, "$1$2").replace(CORRECTION, "$1$2"),
  "0596": (text) => text.replace(SAVED_DAY, "$1$2"),
  "0664": (text) => text.replace(SAVED_PRIVACY.terms, "$1$2").replace(SAVED_PRIVACY.texting, "$1$2").replace(SAVED_DAY, "$1$2"),
  [SNAPSHOT]: (text) => text.replace(/("sha256": ")[0-9a-f]{64}(")/, "$1$2"),
};

// Constraint: a draft takes other paths than a published text, so a run on a draft never counts for a published one.
export function onlyTheDayDiffers(files) {
  for (const { file, tested, now } of files) {
    const number = /^supabase\/(?:migrations\/(0596|0664)|rollbacks\/(0664))_/.exec(file);
    const name = number ? number[1] ?? number[2] : file;
    if (!Object.hasOwn(without, name) || without[name](tested) !== without[name](now)) return `${file} differs in more than the publish day.`;
    if (name === DATES_FILE && [tested, now].some((text) => [PAGE_DAY, PRIVACY_DAY].some((day) => existingAccountsDay(theDay(text, day)[0]) === null))) return "One of the two is a draft, so the run does not count.";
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

export function privacyDayProblem({ today, pages, migration }) {
  const day = theDay(pages, PRIVACY_DAY)[0];
  if (existingAccountsDay(day) === null) return "The Privacy Policy and the SMS Terms have no publish day yet.";
  const saved = theDay(migration, SAVED_PRIVACY.texting);
  if (saved.length !== 2 || saved.some((one) => one !== day)) return `0664 names another day than the pages (${day}).`;
  if (day < today) return `The pages say ${day}, earlier than the release (today is ${today} in Toronto).`;
  if (day > today) return `The pages say ${day}, which has not come yet (today is ${today} in Toronto).`;
  return null;
}

const inFolder = (folder, number) => path.join(ROOT, folder, readdirSync(path.join(ROOT, folder)).find((name) => name.startsWith(number + "_")));
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Toronto" }).format(new Date());

function setPrivacyDay(day) {
  const node = (...args) => execFileSync(process.execPath, args, { cwd: ROOT, encoding: "utf8" });
  const files = { pages: path.join(ROOT, DATES_FILE), migration: inFolder("supabase/migrations", "0664"), rollback: inFolder("supabase/rollbacks", "0664") };
  const read = Object.fromEntries(Object.entries(files).map(([name, file]) => [name, readFileSync(file, "utf8")]));
  const pending = JSON.parse(node("scripts/migration-state.mjs", "--json")).pending_migrations.includes("0664");
  const next = planPrivacyDay({ day, today: today(), pending, ...read });
  for (const [name, file] of Object.entries(files)) writeFileSync(file, next[name]);
  node("scripts/schema-snapshot.mjs", "--write");
  console.log(`Publish day ${day}: the Privacy Policy, the SMS Terms, 0664 and the schema snapshot are set.`);
  console.log(`HONE_SMS_SHARED_NUMBER_HOLD_UNTIL stays empty in Vercel Production: its day is a later decision of the owner, ${next.hold} at the earliest.`);
  console.log("Commit the changed files, then build the texting package again: its files changed.");
}

function main() {
  if (process.argv[2] === "--before-merge") return beforeMerge();
  if (process.argv[2] === "--same-as") return sameAs(process.argv[3] ?? "");
  if (process.argv[2] === "--privacy-check") {
    const problem = privacyDayProblem({ today: today(), pages: readFileSync(path.join(ROOT, DATES_FILE), "utf8"), migration: readFileSync(inFolder("supabase/migrations", "0664"), "utf8") });
    if (problem) throw new Error(`STOP. ${problem} Set it with --privacy while 0664 is not applied.`);
    return console.log("ok: the Privacy Policy, the SMS Terms and 0664 name today.");
  }
  if (process.argv[2] === "--privacy") return setPrivacyDay(process.argv[3] ?? "");
  const day = process.argv[2] ?? "";
  const file = inFolder("supabase/migrations", "0596");
  const pagesFile = path.join(ROOT, DATES_FILE);
  const node = (...args) => execFileSync(process.execPath, args, { cwd: ROOT, encoding: "utf8" });
  const state = JSON.parse(node("scripts/migration-state.mjs", "--json"));
  const next = planPublishDay({
    day,
    today: today(),
    pending: state.pending_migrations.includes("0596"),
    pages: readFileSync(pagesFile, "utf8"),
    migration: readFileSync(file, "utf8"),
  });
  writeFileSync(pagesFile, next.pages);
  writeFileSync(file, next.migration);
  node("scripts/schema-snapshot.mjs", "--write");
  console.log(`Publish day ${day}: the pages, 0596 and the schema snapshot are set.`);
  console.log(`HONE_SMS_SHARED_NUMBER_HOLD_UNTIL stays empty in Vercel Production: its day is a later decision of the owner, ${next.hold} at the earliest.`);
  console.log("Commit the changed files, then build the 0596 package again: its files changed.");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
