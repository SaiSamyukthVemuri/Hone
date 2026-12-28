import { PortraitImage } from "./PortraitImage";
import { Suspense } from "react";
import { clientAvatarInitials } from "@/lib/clients/profile-avatar";
import { clientDisplayName, type ClientIdentityFields } from "@/lib/clients/identity";

async function Portrait({ source }: { source: Promise<string | null> }) {
  const url = await source;
  return url ? <PortraitImage key={url} url={url} /> : null;
}

export function VisitPortrait({ client }: {
  client: (ClientIdentityFields & { portrait?: Promise<string | null> }) | null;
}) {
  return (
    <span aria-hidden="true" className="relative grid size-10 shrink-0 place-items-center overflow-hidden rounded-full bg-surface-sunken group-data-[current=true]/visit:bg-surface text-sm font-medium">
      {clientAvatarInitials(client && clientDisplayName(client))}
      {client?.portrait && <Suspense fallback={null}><Portrait source={client.portrait} /></Suspense>}
    </span>
  );
}
