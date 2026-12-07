import { clientDisplayName, type ClientIdentityFields } from "@/lib/clients/identity";

export function profileNameLines(client: ClientIdentityFields): { display: string; labelAsNameOnFile: boolean } {
  const display = clientDisplayName(client);
  const hasPreferred = (client.preferred_name ?? "").trim() !== "";
  return { display, labelAsNameOnFile: !hasPreferred && display !== "" };
}
