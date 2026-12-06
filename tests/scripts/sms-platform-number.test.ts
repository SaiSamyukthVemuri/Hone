import { describe, expect, it } from "vitest";
// @ts-expect-error -- a plain .mjs operator script with no type declarations
import { exitCodeFor, parsePlatformArgs, runPlatform } from "../../scripts/sms-platform-number.mjs";

// HON-93 / 0427: the operator command that lists Hone's own sending identity. The database behaviour is in
// tests/db/studio-sms-pause-0427.db.test.ts.

describe("parsePlatformArgs", () => {
  it("needs an actor and a number or a Messaging Service, each well formed", () => {
    expect(parsePlatformArgs(["--actor", "ops", "--phone", "+15555550100"])).toEqual({ phone: "+15555550100", service: null, actor: "ops" });
    expect(parsePlatformArgs(["--actor", "ops", "--service", "MG" + "a".repeat(32)]).service).toBe("MG" + "a".repeat(32));
    expect(parsePlatformArgs(["--phone", "+15555550100"]).error).toMatch(/--actor/);
    expect(parsePlatformArgs(["--actor", "ops"]).error).toMatch(/--phone, --service/);
    expect(parsePlatformArgs(["--actor", "ops", "--phone", "5555550100"]).error).toMatch(/E\.164/);
    expect(parsePlatformArgs(["--actor", "ops", "--service", "MGshort"]).error).toMatch(/Messaging Service/);
    expect(parsePlatformArgs(["--db-url=x", "--actor", "ops", "--phone", "+15555550100"]).error).toMatch(/never taken/);
  });
});

describe("runPlatform", () => {
  it("calls the one writer with the number, the service and the actor", async () => {
    const calls: Array<{ text: string; values: unknown[] }> = [];
    const out = await runPlatform(
      { query: async (text: string, values: unknown[]) => (calls.push({ text, values }), { rows: [{ r: { result: "registered", added: ["phone"] } }] }) },
      { phone: "+15555550100", service: null, actor: "ops" },
    );
    expect(calls).toEqual([{ text: "select public.register_sms_platform_number($1, $2, $3) as r", values: ["+15555550100", null, "ops"] }]);
    expect(out).toEqual({ result: "registered", added: ["phone"] });
  });

  it("reports which identities were added (Codex P2 4818625813), and a malformed answer as an error with nothing added", async () => {
    const run = (r: unknown) => runPlatform({ query: async () => ({ rows: [{ r }] }) }, { phone: "+15555550100", service: "MG" + "a".repeat(32), actor: "ops" });
    expect(await run({ result: "registered", added: ["messaging_service"] })).toEqual({ result: "registered", added: ["messaging_service"] });
    expect(await run({ result: "already_registered", added: [] })).toEqual({ result: "already_registered", added: [] });
    expect(await run("registered")).toEqual({ result: "error", added: [] });
    expect(await run({ result: "registered", added: ["phone", "nonsense"] })).toEqual({ result: "error", added: [] });
  });
});

// Privacy addendum I.2: the launch gate stops on registered_held_by_studio, so the command fails on it too.
describe("exitCodeFor", () => {
  it("zero only for registered and already_registered; held by a studio, invalid input and error fail", () => {
    expect(exitCodeFor("registered")).toBe(0);
    expect(exitCodeFor("already_registered")).toBe(0);
    for (const r of ["registered_held_by_studio", "invalid_input", "error"]) expect(exitCodeFor(r), r).toBe(1);
  });
});
