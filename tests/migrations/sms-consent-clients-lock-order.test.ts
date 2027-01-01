import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// A migration that holds a weaker lock on clients and then asks for ACCESS EXCLUSIVE deadlocks with a booking that has read clients and is
// about to write it. 0409 once did this (drop trigger after a foreign key) and cost live bookings in a rehearsal. ACCESS EXCLUSIVE as the
// FIRST lock on clients is fine: the file then waits while it holds nothing on that table.
// Not seen here, because the text does not name clients: dropping a foreign key to clients, or a table that has one.
const ELEVEN = ["0409", "0410", "0423", "0426", "0427", "0428", "0449", "0458", "0650", "0730", "0731"];
const files = readdirSync("supabase/migrations");
const read = (version: string) => {
  const names = files.filter((f) => f.startsWith(`${version}_`));
  expect(names, version).toHaveLength(1);
  return readFileSync(`supabase/migrations/${names[0]}`, "utf8");
};

const CLIENTS = String.raw`(?:only\s+)?(?:public\.)?clients\b`;
const ACCESS_EXCLUSIVE = [
  String.raw`\bdrop\s+trigger\b[^;]*\bon\s+${CLIENTS}`,
  String.raw`\b(?:create|alter|drop)\s+policy\b[^;]*?\bon\s+${CLIENTS}`,
  String.raw`\balter\s+table\s+(?:if\s+exists\s+)?${CLIENTS}`,
  String.raw`\b(?:drop\s+table|truncate|cluster|reindex|vacuum)\b[^;]*\b${CLIENTS}`,
  String.raw`\block\s+(?:table\s+)?[^;]*\b${CLIENTS}(?![^;]*\bin\s+(?:access\s+share|row\s+share|row\s+exclusive|share\s+update\s+exclusive|share|share\s+row\s+exclusive|exclusive)\s+mode)`,
].map((p) => new RegExp(p, "i"));

/** The statements the file runs: comments go, and so do function bodies, which only run later. A do block runs now and stays. */
const statements = (sql: string) =>
  sql
    .replace(/--[^\n]*/g, "")
    .replace(/(\$\w*\$)[\s\S]*?\1/g, (body, _tag, at: number, all: string) => (/\bdo\s*$/i.test(all.slice(0, at)) ? body : "''"))
    .split(";")
    .map((s) => s.trim())
    .filter((s) => new RegExp(String.raw`\b${CLIENTS}`, "i").test(s));

/** Every statement that takes ACCESS EXCLUSIVE on clients after an earlier statement took something weaker. */
const upgrades = (sql: string) => {
  let weaker = false;
  let full = false;
  return statements(sql).filter((s) => {
    const strong = ACCESS_EXCLUSIVE.some((p) => p.test(s));
    const bad = strong && weaker && !full;
    if (strong) full = true;
    else weaker = true;
    return bad;
  });
};

describe("the eleven text-consent migrations never upgrade to ACCESS EXCLUSIVE on clients", () => {
  it.each(ELEVEN)("%s", (version) => {
    expect(upgrades(read(version))).toEqual([]);
  });

  it("sees the foreign keys and the trigger that 0409 puts on clients", () => {
    expect(statements(read("0409")).map((s) => s.split(/\s+/).slice(0, 4).join(" "))).toEqual([
      "create table if not",
      "create table if not",
      "create or replace trigger",
    ]);
  });

  it("reports the drop that 0409 had", () => {
    const fixed = read("0409");
    const old = fixed.replace(
      "create or replace trigger sms_end_client_consent",
      "drop trigger if exists sms_end_client_consent on public.clients;\ncreate trigger sms_end_client_consent",
    );
    expect(old).not.toBe(fixed);
    expect(upgrades(old)).toEqual(["drop trigger if exists sms_end_client_consent on public.clients"]);
  });

  it.each([
    "alter table public.clients add column x int",
    "create policy p on public.clients for select using (true)",
    "lock table public.studios, public.clients",
    "lock table public.clients in access exclusive mode",
    "do $$ begin drop trigger if exists t on public.clients; end $$",
  ])("reports after a weaker lock, and accepts as the first lock: %s", (strong) => {
    const weak = "create table public.x (c uuid references public.clients (id));\n";
    expect(upgrades(`${weak}${strong};`)).toHaveLength(1);
    expect(upgrades(`${strong};\n${weak}`)).toEqual([]);
  });

  it.each([
    "lock table public.clients in share row exclusive mode",
    "create or replace trigger t after update on public.clients for each row execute function public.f()",
    "create function public.f() returns trigger language plpgsql as $$ begin drop trigger t on public.clients; end $$",
  ])("accepts after a weaker lock: %s", (fine) => {
    expect(upgrades(`create table public.x (c uuid references public.clients (id));\n${fine};`)).toEqual([]);
  });
});

describe("0734 takes its table locks in the order a booking writes", () => {
  it("locks appointments before the audit, ahead of every other statement", () => {
    const run = read("0734")
      .replace(/--[^\n]*/g, "")
      .split(";")
      .map((s) => s.trim().replace(/\s+/g, " "));
    expect(run.slice(0, 3)).toEqual([
      "begin",
      "set local lock_timeout = '5s'",
      "lock table public.appointments, public.clients, public.appointment_audit, public.studios in share row exclusive mode",
    ]);
  });
});
