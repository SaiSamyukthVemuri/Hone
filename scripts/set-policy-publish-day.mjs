#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { existingAccountsDay } from "../lib/legal/policy-dates.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const USAGE = "node scripts/set-policy-publish-day.mjs YYYY-MM-DD   (the day the new Terms and Privacy pages go live, Toronto time)";
const DATES_FILE = "lib/legal/policy-dates.ts";
const PAGE_DAY = /(export const POLICY_PUBLISHED_ON: string = ")[^"]*(";)/g;
const SAVED_DAY = /(as \$\$ select ')(?:draft-)?\d{4}-\d{2}-\d{2}('::text \$\$;)/g;

function replaceExactly(source, pattern, day, times, name) {
  if ([...source.matchAll(pattern)].length !== times) throw new Error(`${name}: expected ${times} publish day(s), so nothing was changed.`);
  return source.replace(pattern, (_all, before, after) => before + day + after);
}

export function planPublishDay({ day, today, pending, pages, migration }) {
  const hold = existingAccountsDay(day);
  if (hold === null) throw new Error(`Not a real day. ${USAGE}`);
  if (day < today) throw new Error(`${day} has passed (today is ${today} in Toronto). Existing accounts would get too little notice.`);
  if (!pending) throw new Error("Migration 0596 is applied and must not change. A new publish day needs a new migration.");
  return {
    hold,
    pages: replaceExactly(pages, PAGE_DAY, day, 1, DATES_FILE),
    migration: replaceExactly(migration, SAVED_DAY, day, 2, "0596"),
  };
}

function main() {
  const day = process.argv[2] ?? "";
  const folder = path.join(ROOT, "supabase/migrations");
  const file = path.join(folder, readdirSync(folder).find((name) => name.startsWith("0596_")));
  const pagesFile = path.join(ROOT, DATES_FILE);
  const node = (...args) => execFileSync(process.execPath, args, { cwd: ROOT, encoding: "utf8" });
  const state = JSON.parse(node("scripts/migration-state.mjs", "--json"));
  const next = planPublishDay({
    day,
    today: new Intl.DateTimeFormat("en-CA", { timeZone: "America/Toronto" }).format(new Date()),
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
