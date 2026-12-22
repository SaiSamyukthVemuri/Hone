import { DatabaseError } from "pg";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { publishMachineContractFixture } from "@/e2e/helpers/machine-contracts";
import { planContractPublication } from "@/lib/machines/contract-publication";

const { sql } = vi.hoisted(() => ({ sql: vi.fn() }));
vi.mock("@/e2e/helpers/seed", () => ({ sql }));

const multiplex = planContractPublication().publish.find((row) =>
  row.p_machine_profile_id === "dectro-apilus:xcell-pur" && row.p_mode_key === "multiplex",
)!;

const rejected = (code: string, constraint?: string) =>
  Object.assign(new DatabaseError("publication refused", 0, "error"), { code, constraint });

describe("browser machine contract fixture", () => {
  beforeEach(() => sql.mockReset());

  it("uses the immutable publication RPC with the complete configured contract", async () => {
    sql.mockResolvedValueOnce([]);
    await publishMachineContractFixture(multiplex);
    expect(sql).toHaveBeenCalledExactlyOnceWith(
      "select public.sync_machine_profile_contract($1,$2,$3,$4,$5,$6::jsonb)",
      ["dectro-apilus:xcell-pur", multiplex.p_machine_profile_version, "multiplex",
        multiplex.p_channels_max, multiplex.p_requires_installed_option, JSON.stringify(multiplex.p_fields)],
    );
  });

  it("replays the exact RPC once after a competing publication wins the mode key", async () => {
    sql.mockRejectedValueOnce(rejected("23505", "machine_profile_mode_contract_pkey")).mockResolvedValueOnce([]);
    await publishMachineContractFixture(multiplex);
    expect(sql).toHaveBeenCalledTimes(2);
    expect(sql.mock.calls[0]).toEqual(sql.mock.calls[1]);
  });

  it("propagates an incompatible contract found after the race", async () => {
    const incompatible = rejected("23001");
    sql.mockRejectedValueOnce(rejected("23505", "machine_profile_mode_contract_pkey")).mockRejectedValueOnce(incompatible);
    await expect(publishMachineContractFixture(multiplex)).rejects.toBe(incompatible);
    expect(sql).toHaveBeenCalledTimes(2);
  });

  it.each([
    rejected("42501"),
    rejected("23505", "machine_profile_field_contract_pkey"),
  ])("does not retry or swallow an unrelated database error", async (error) => {
    sql.mockRejectedValueOnce(error);
    await expect(publishMachineContractFixture(multiplex)).rejects.toBe(error);
    expect(sql).toHaveBeenCalledTimes(1);
  });
});
