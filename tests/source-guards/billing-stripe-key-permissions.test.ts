import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
const CALL = /\bstripe\.((?:[a-zA-Z]+\.)+[a-zA-Z]+)\(/g;
const NO_REQUEST = new Set(["webhooks.constructEvent"]);

it("the permission table names every Stripe call the subscription key makes, and no other", () => {
  const code = ["lib/subscriptions", "scripts/billing"].flatMap((dir) => readdirSync(path.join(ROOT, dir)).filter((f) => /\.(ts|mjs)$/.test(f)).map((f) => read(path.join(dir, f))));
  const made = new Set(code.flatMap((source) => [...source.matchAll(CALL)].map((m) => m[1])).filter((call) => !NO_REQUEST.has(call)));
  const table = read("docs/billing/STRIPE-KEY-PERMISSIONS.md").split("\n").filter((line) => line.startsWith("| `"));
  const named = new Set(table.flatMap((line) => [...line.split("|")[3].matchAll(/`([^`]+)`/g)].map((m) => m[1])));
  expect(made.size).toBeGreaterThan(15);
  expect([...named].sort()).toEqual([...made].sort());
});
