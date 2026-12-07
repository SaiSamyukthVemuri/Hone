import { unarchiveClientAction } from "./[id]/actions";
import { UnarchiveClientForm } from "./UnarchiveClientForm";

export function UnarchiveRowControl({ client }: { client: { id: string } }) {
  return (
    <UnarchiveClientForm action={unarchiveClientAction} clientId={client.id} variant="primary" size="sm">
      Unarchive
    </UnarchiveClientForm>
  );
}
