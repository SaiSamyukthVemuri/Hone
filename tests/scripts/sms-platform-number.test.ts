import { describe, expect, it } from "vitest";
// @ts-expect-error -- a plain .mjs operator script with no type declarations
import { exitCodeFor, parsePlatformArgs, runAttribution, runPlatform } from "../../scripts/sms-platform-number.mjs";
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
describe("exitCodeFor", () => {
  it("zero only for registered and already_registered; held by a studio, invalid input and error fail", () => {
    expect(exitCodeFor("registered")).toBe(0);
    expect(exitCodeFor("already_registered")).toBe(0);
    for (const r of ["registered_held_by_studio", "invalid_input", "error"]) expect(exitCodeFor(r), r).toBe(1);
  });
});
describe("--attribute-legacy-stops (Sam, 11 Dec 2026: pre-stack STOPs belong to the shared number)", () => {
  it("takes the shared number and an actor, never a Messaging Service", () => {
    expect(parsePlatformArgs(["--attribute-legacy-stops", "--actor", "ops", "--phone", "+15555550100"])).toEqual({
      phone: "+15555550100",
      service: null,
      actor: "ops",
      attribute: true,
    });
    expect(parsePlatformArgs(["--attribute-legacy-stops", "--actor", "ops"]).error).toMatch(/--phone/);
    expect(parsePlatformArgs(["--attribute-legacy-stops", "--actor", "ops", "--phone", "+15555550100", "--service", "MG" + "a".repeat(32)]).error).toMatch(/no --service/);
  });
  it("calls the one attribution command and reports its result; a malformed answer is an error", async () => {
    const calls: Array<{ text: string; values: unknown[] }> = [];
    const run = (r: unknown) =>
      runAttribution({ query: async (text: string, values: unknown[]) => (calls.push({ text, values }), { rows: [{ r }] }) }, { phone: "+15555550100", actor: "ops" });
    expect(await run({ result: "attributed", rows: 3 })).toEqual({ result: "attributed", rows: 3 });
    expect(calls[0]).toEqual({ text: "select public.attribute_legacy_sms_stops($1, $2) as r", values: ["+15555550100", "ops"] });
    expect(await run({ result: "attributed", rows: -1 })).toEqual({ result: "error", rows: 0 });
    expect(await run({ result: "nonsense", rows: 0 })).toEqual({ result: "error", rows: 0 });
    expect(exitCodeFor("attributed")).toBe(0);
    expect(exitCodeFor("already_attributed")).toBe(0);
    for (const r of ["not_a_platform_number", "held_by_studio", "attributed_to_another_number"]) expect(exitCodeFor(r), r).toBe(1);
  });
});
