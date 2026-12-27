import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => { throw new Error("unused"); } }));
import { readStudioClientFee } from "@/lib/admin/platform-fee";

// Which words about Hone's fee on client payments an offer gets, from what is saved for the studio.
type Answer = { data: unknown; error: { code: string } | null };
const NONE: Answer = { data: null, error: null };
const read = (exemption: Answer, setting: Answer) => {
  const from = (table: string) => {
    const b: Record<string, unknown> = {};
    for (const key of ["select", "eq", "order", "limit"]) b[key] = () => b;
    b.maybeSingle = async () => (table === "studio_platform_fee_exemptions" ? exemption : setting);
    return b;
  };
  return readStudioClientFee({ from } as unknown as Parameters<typeof readStudioClientFee>[0], "studio");
};
const ok = (data: unknown): Answer => ({ data, error: null });
const failed = (code: string): Answer => ({ data: null, error: { code } });

beforeEach(() => vi.stubEnv("HONE_PLATFORM_FEE", "on"));
afterEach(() => vi.unstubAllEnvs());

it.each([
  ["nothing saved", NONE, NONE, "after_acceptance"],
  ["prepared or accepted, not on", NONE, ok({ enabled: false }), "after_acceptance"],
  ["accepted and on", NONE, ok({ enabled: true }), "running"],
  ["exempt, also when a fee was on before", ok({ exempt: true }), ok({ enabled: true }), "exempt"],
  ["exemption ended", ok({ exempt: false }), NONE, "after_acceptance"],
  ["a database without the fee tables", failed("42P01"), failed("42P01"), "after_acceptance"],
  ["exemption not readable", failed("57014"), ok({ enabled: true }), null],
  ["setting not readable", NONE, failed("57014"), null],
] as const)("%s", async (_name, exemption, setting, expected) => {
  expect(await read(exemption, setting)).toBe(expected);
});

it("a fee that is on for the studio is not running while Hone's own switch is off", async () => {
  vi.stubEnv("HONE_PLATFORM_FEE", "");
  expect(await read(NONE, ok({ enabled: true }))).toBe("after_acceptance");
});
