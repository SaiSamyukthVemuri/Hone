import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../..");
const SEND_SITE = /Messages\.json|["'`]\/Verifications["'`]/g;
// Reading an account's incoming texts (a GET with no form) sends nothing.
const LIST_READ = /export async function listInboundTexts\([\s\S]*?\n}\n/;
const PROVIDER_STOP_READ = /export async function readProviderStops\([\s\S]*?\n}\n/;
const CHECK = /\bisSupportedSmsDestination\(/g;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.tsx?$/.test(name) ? [full] : [];
  });
}

const sendFiles = ["app", "lib"]
  .flatMap((dir) => sourceFiles(path.join(ROOT, dir)))
  .map((file) => ({ file: path.relative(ROOT, file), text: readFileSync(file, "utf8").replace(LIST_READ, "").replace(PROVIDER_STOP_READ, "") }))
  .filter(({ text }) => (text.match(SEND_SITE) ?? []).length > 0);

function indexesOf(text: string, re: RegExp): number[] {
  return [...text.matchAll(re)].map((m) => m.index ?? -1);
}

describe("every outbound Twilio text asks the Canada/US destination check first", () => {
  it("finds the known send sites, so a new one cannot hide", () => {
    expect(sendFiles.map(({ file }) => file).sort()).toEqual([
      "lib/sms/provider/twilio-provider.ts",
      "lib/sms/twilio.ts",
      "lib/waitlist/mobile-verification/twilio-verify-provider.ts",
    ]);
  });

  it.each(sendFiles.map(({ file }) => file))("%s checks the destination once per send site", (file) => {
    const text = sendFiles.find((s) => s.file === file)!.text;
    const sites = (text.match(SEND_SITE) ?? []).length;
    const checks = (text.match(CHECK) ?? []).length;
    expect(checks).toBe(sites);
  });

  it("each send site's own function checks the destination before it", () => {
    for (const { file, text } of sendFiles) {
      const functionStarts = indexesOf(text, /(?:async\s+(?:function\s+)?\w+|function\s+\w+)\s*\(/g);
      const checks = indexesOf(text, CHECK);
      for (const site of indexesOf(text, SEND_SITE)) {
        const owner = Math.max(...functionStarts.filter((i) => i < site));
        expect(checks.some((c) => c > owner && c < site), `${file} @${site}`).toBe(true);
      }
    }
  });

  it("the one list read never carries a form, so it cannot send", () => {
    const read = LIST_READ.exec(readFileSync(path.join(ROOT, "lib/sms/provider/twilio-subaccounts.ts"), "utf8"))?.[0] ?? "";
    expect(read.match(/accountRequest\([^)]*\)/g)).toEqual(["accountRequest(account, url, undefined, LIST_LIMIT_MS)"]);
  });

  it("the question about a STOP never carries a form or a method, so it cannot send", () => {
    const read = PROVIDER_STOP_READ.exec(readFileSync(path.join(ROOT, "lib/sms/twilio.ts"), "utf8"))?.[0] ?? "";
    expect(read.match(/\bfetch\(/g)).toHaveLength(1);
    expect(read).not.toMatch(/\b(method|body)\s*:/);
  });

  it("there is exactly one definition of the check, in lib/sms/phone.ts", () => {
    const definitions = ["app", "lib", "components"]
      .flatMap((dir) => sourceFiles(path.join(ROOT, dir)))
      .filter((file) => /export function isSupportedSmsDestination\(/.test(readFileSync(file, "utf8")))
      .map((file) => path.relative(ROOT, file));
    expect(definitions).toEqual(["lib/sms/phone.ts"]);
  });
});
