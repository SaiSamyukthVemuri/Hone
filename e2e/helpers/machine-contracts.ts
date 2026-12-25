import { DatabaseError } from "pg";
import type { Publication } from "../../lib/machines/contract-publication";
import { sql } from "./seed";

/** Runs a contract publication, once more when another worker's equal one committed first. The command itself refuses a different contract. */
export async function publishAlongside(publish: () => Promise<unknown>): Promise<void> {
  try {
    await publish();
  } catch (error) {
    if (!(error instanceof DatabaseError) || error.code !== "23505" || error.constraint !== "machine_profile_mode_contract_pkey") {
      throw error;
    }
    await publish();
  }
}

export async function publishMachineContractFixture(contract: Publication): Promise<void> {
  await publishAlongside(() => sql("select public.sync_machine_profile_contract($1,$2,$3,$4,$5,$6::jsonb)", [
    contract.p_machine_profile_id,
    contract.p_machine_profile_version,
    contract.p_mode_key,
    contract.p_channels_max,
    contract.p_requires_installed_option,
    JSON.stringify(contract.p_fields),
  ]));
}
