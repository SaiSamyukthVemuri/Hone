import { DatabaseError } from "pg";
import type { Publication } from "../../lib/machines/contract-publication";
import { sql } from "./seed";

type ContractFixture = Omit<Publication, "p_fields"> & { p_fields: readonly unknown[] };

export async function publishMachineContractFixture(contract: ContractFixture): Promise<void> {
  const publish = () => sql("select public.sync_machine_profile_contract($1,$2,$3,$4,$5,$6::jsonb)", [
    contract.p_machine_profile_id,
    contract.p_machine_profile_version,
    contract.p_mode_key,
    contract.p_channels_max,
    contract.p_requires_installed_option,
    JSON.stringify(contract.p_fields),
  ]);

  try {
    await publish();
  } catch (error) {
    if (!(error instanceof DatabaseError) || error.code !== "23505" || error.constraint !== "machine_profile_mode_contract_pkey") {
      throw error;
    }
    // A competing fixture committed first. The same RPC checks that its entire immutable contract matches.
    await publish();
  }
}
