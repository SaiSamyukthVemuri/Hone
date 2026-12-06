"use client";

import { useState } from "react";
import { IntakeReissueCard } from "@/app/(app)/clients/[id]/intake/IntakeReissueCard";

// HON-44: request a missing intake from the visit, through the existing
// "Send a new intake form" card and its action. Offered only when the visit
// OPENED with no intake on file. The decision is kept for this visit's
// lifetime: the request revalidates the visit, and the refreshed page has an
// intake on file, which must not unmount the card and take the new link and
// Copy link with it. A fresh navigation decides again from the server.
export function VisitIntakeRequest({
  clientId,
  clientHasEmail,
  noIntake,
}: {
  clientId: string;
  clientHasEmail: boolean;
  noIntake: boolean;
}) {
  const [offered] = useState(noIntake);
  if (!offered) return null;
  return <IntakeReissueCard clientId={clientId} clientHasEmail={clientHasEmail} />;
}
