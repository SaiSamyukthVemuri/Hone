import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// QA-P19-01: every cron route must have exactly one recorded scheduling decision, or work that the app promises
// will happen "in the background" never runs. A decision is either a vercel.json entry, or a row in the schedule
// table of docs/08_EMAIL_SMS_AND_CRON.md (external scheduler, or intentionally not scheduled).
const CRON_DIR = "app/api/cron";
const routes = readdirSync(CRON_DIR, { withFileTypes: true })
  .filter((d) => d.isDirectory() && existsSync(join(CRON_DIR, d.name, "route.ts")))
  .map((d) => `/api/cron/${d.name}`)
  .sort();
const vercel = (JSON.parse(readFileSync("vercel.json", "utf8")) as { crons?: { path: string }[] }).crons ?? [];
const inVercel = new Set(vercel.map((c) => c.path));
const docs = readFileSync("docs/08_EMAIL_SMS_AND_CRON.md", "utf8");
const scheduleTable = docs.slice(docs.indexOf("**Schedules:**"), docs.indexOf("\n### ", docs.indexOf("**Schedules:**")));
const documented = new Set([...scheduleTable.matchAll(/^\| `(\/api\/cron\/[a-z0-9-]+)` \|/gm)].map((m) => m[1]));

describe("QA-P19-01: every background job has a scheduling decision", () => {
  it("finds the cron routes and the schedule table", () => {
    expect(routes.length).toBeGreaterThanOrEqual(10);
    expect(documented.size).toBeGreaterThanOrEqual(5);
  });
  it.each(routes)("%s is scheduled in vercel.json or listed in the schedule table", (route) => {
    expect(inVercel.has(route) || documented.has(route), `${route} has no scheduling decision`).toBe(true);
  });
  // Ported from the QA archive with one exclusion: its last test required the batch route to be LIVE-scheduled. Activation needs the
  // operator's approval, so here it must have a declared, recorded decision; the activation change asserts the vercel.json entry.
  it("the over-invite batch route has a declared schedule on record, and no page promises background sending while it is not active", () => {
    const route = "/api/cron/waitlist-invitation-batches";
    const row = scheduleTable.split("\n").find((l) => l.startsWith(`| \`${route}\``)) ?? "";
    expect(row).toMatch(/every 15 minutes/);
    expect(row).toMatch(/daily `vercel\.json` fallback/);
    expect(inVercel.has(route) || /NOT ACTIVE/.test(row)).toBe(true);
    expect(row).not.toMatch(/NOT scheduled/i);
    if (/NOT ACTIVE/.test(row)) {
      for (const page of ["link", "batches", "form"]) expect(readFileSync(`components/waitlist/over-invite-${page}.tsx`, "utf8"), page).not.toMatch(/in the background/);
    }
  });
});
