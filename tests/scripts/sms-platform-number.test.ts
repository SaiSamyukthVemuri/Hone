import { describe, expect, it } from "vitest";
// @ts-expect-error -- a plain .mjs operator script with no type declarations
import { exitCodeFor, KEEP_FOR_EVERY_NUMBER, parsePlatformArgs, runAttribution, runPlatform } from "../../scripts/sms-platform-number.mjs";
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
  const ATTRIBUTE = "select public.attribute_legacy_sms_stops($1, $2) as r";
  const run = async (r: unknown, kept: string[]) => {
    const calls: Array<{ text: string; values?: unknown[] }> = [];
    const query = async (text: string, values?: unknown[]) => {
      calls.push({ text, values });
      return { rows: text === KEEP_FOR_EVERY_NUMBER ? kept.map((k) => ({ kept: k })) : [{ r }] };
    };
    return { out: await runAttribution({ query }, { phone: "+15555550100", actor: "ops" }), calls };
  };
  it("keeps every such STOP for every number first, then names the shared number, in one transaction", async () => {
    const { out, calls } = await run({ result: "attributed", rows: 2 }, ["recorded", "recorded"]);
    expect(out).toEqual({ result: "attributed", rows: 2, kept: 2 });
    expect(calls.map((c) => c.text)).toEqual(["begin", KEEP_FOR_EVERY_NUMBER, ATTRIBUTE, "commit"]);
    expect(calls[2]!.values).toEqual(["+15555550100", "ops"]);
    expect((await run({ result: "attributed", rows: 2 }, ["recorded", "duplicate"])).out).toEqual({ result: "attributed", rows: 2, kept: 2 });
    expect((await run({ result: "already_attributed", rows: 0 }, [])).out).toEqual({ result: "already_attributed", rows: 0, kept: 0 });
  });
  it.each<[string, unknown, string[], string]>([
    ["one STOP was not kept", { result: "attributed", rows: 2 }, ["recorded", "invalid_input"], "error"],
    ["the database refused the number", { result: "held_by_studio", rows: 0 }, ["recorded"], "held_by_studio"],
    ["a malformed count", { result: "attributed", rows: -1 }, [], "error"],
    ["an unknown result", { result: "nonsense", rows: 0 }, [], "error"],
  ])("%s: everything is undone", async (_name, r, kept, result) => {
    const { out, calls } = await run(r, kept);
    expect(out).toEqual({ result, rows: 0, kept: 0 });
    expect(calls.at(-1)!.text).toBe("rollback");
  });
  it("a database error is undone and reported", async () => {
    const texts: string[] = [];
    const query = async (text: string) => {
      texts.push(text);
      if (text === ATTRIBUTE) throw new Error("lock timeout");
      return { rows: [] };
    };
    await expect(runAttribution({ query }, { phone: "+15555550100", actor: "ops" })).rejects.toThrow("lock timeout");
    expect(texts.at(-1)).toBe("rollback");
  });
  it("an old STOP without a hash beside newer ones with one: nothing is changed, and it says what to run first", async () => {
    const texts: string[] = [];
    const query = async (text: string) => {
      texts.push(text);
      if (text === KEEP_FOR_EVERY_NUMBER) throw Object.assign(new Error("a write without hashes is refused"), { code: "55000" });
      return { rows: [] };
    };
    const out = await runAttribution({ query }, { phone: "+15555550100", actor: "ops" });
    expect(out).toEqual({ result: "hash_the_old_stops_first", rows: 0, kept: 0 });
    expect(texts).not.toContain(ATTRIBUTE);
    expect(texts.at(-1)).toBe("rollback");
    expect(exitCodeFor(out.result)).toBe(1);
  });
  it("only a finished run exits with zero", () => {
    expect(exitCodeFor("attributed")).toBe(0);
    expect(exitCodeFor("already_attributed")).toBe(0);
    for (const r of ["not_a_platform_number", "held_by_studio", "attributed_to_another_number"]) expect(exitCodeFor(r), r).toBe(1);
  });
});
