import { adminQuery } from "./harness";

const FNS = [
  "public.receptionist_client_directory(uuid, text, text[], text, integer, integer)",
  "public.receptionist_client_contacts_v2(uuid, text, integer)",
];

export async function reopenOlderContactCommands(): Promise<void> {
  for (const f of FNS) await adminQuery(`grant execute on function ${f} to authenticated`);
}

export async function closeOlderContactCommands(): Promise<void> {
  for (const f of FNS) await adminQuery(`revoke all on function ${f} from public, anon, authenticated, service_role`);
}
