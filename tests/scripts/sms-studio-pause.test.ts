import { describe, expect, it } from "vitest";
// @ts-expect-error -- a plain .mjs operator script with no type declarations
import { USAGE, parsePauseArgs, runPause } from "../../scripts/sms-studio-pause.mjs";

// HON-93 / 0427: the operator command for pausing one studio's SMS. The database behaviour is in tests/db/studio-sms-pause-0427.db.test.ts;
// this proves the command line and the calls it makes.

const STUDIO = "44444444-4444-4444-8444-444444444444";

describe("parsePauseArgs", () => {
  it("pause and resume need an actor and a reason", () => {
    expect(parsePauseArgs(["--studio", STUDIO, "--pause", "--actor", "ops", "--reason", "carrier complaint"])).toEqual({
      mode: "pause",
      studio: STUDIO,
      actor: "ops",
      reason: "carrier complaint",
    });
    expect(parsePauseArgs(["--studio", STUDIO, "--pause", "--reason", "carrier complaint"]).error).toMatch(/--actor/);
    expect(parsePauseArgs(["--studio", STUDIO, "--resume", "--actor", "ops"]).error).toMatch(/--reason/);
    expect(parsePauseArgs(["--studio", STUDIO, "--resume", "--actor", "ops", "--reason", "ok"]).error).toMatch(/--reason/);
  });

  it("--help says the reason never holds a client name or number (Privacy addendum D.1)", () => {
    expect(parsePauseArgs(["--help"])).toEqual({ mode: "help" });
    expect(USAGE).toContain("never put a client name, a phone number or message text in it");
  });

  it("state is read only and needs nothing else", () => {
    expect(parsePauseArgs(["--studio", STUDIO, "--state"])).toEqual({ mode: "state", studio: STUDIO });
  });

  it("refuses a bad studio id, no mode, two modes, and a database URL argument", () => {
    expect(parsePauseArgs(["--studio", "not-a-uuid", "--state"]).error).toMatch(/--studio/);
    expect(parsePauseArgs(["--studio", STUDIO]).error).toMatch(/exactly one/);
    expect(parsePauseArgs(["--studio", STUDIO, "--pause", "--resume", "--actor", "a", "--reason", "abc"]).error).toMatch(/exactly one/);
    expect(parsePauseArgs(["--db-url=postgres://x", "--studio", STUDIO, "--state"]).error).toMatch(/never taken from the command line/);
  });
});

describe("runPause", () => {
  function fakeClient(result: string) {
    const calls: Array<{ text: string; values: unknown[] }> = [];
    return {
      calls,
      query: async (text: string, values: unknown[]) => {
        calls.push({ text, values });
        return { rows: [text.includes("set_studio_sms_pause") ? { r: result } : { s: { paused: result === "paused" } }] };
      },
    };
  }

  it("a pause calls the one writer with the actor and reason, then reads the state back", async () => {
    const c = fakeClient("paused");
    const out = await runPause(c, { mode: "pause", studio: STUDIO, actor: "ops", reason: "carrier complaint" });
    expect(c.calls[0]).toEqual({ text: "select public.set_studio_sms_pause($1, $2, $3, $4) as r", values: [STUDIO, true, "ops", "carrier complaint"] });
    expect(c.calls[1]!.text).toContain("studio_sms_pause_state");
    expect(out).toEqual({ result: "paused", state: { paused: true } });
  });

  it("state writes nothing", async () => {
    const c = fakeClient("paused");
    await runPause(c, { mode: "state", studio: STUDIO });
    expect(c.calls.map((x) => x.text).join(" ")).not.toContain("set_studio_sms_pause");
  });
});
