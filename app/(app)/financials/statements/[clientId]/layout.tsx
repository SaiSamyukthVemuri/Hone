import type { ReactNode } from "react";

import { reimbursementReceiptHref } from "@/lib/finance/reimbursement-receipt";
import { reimbursementReceiptEnabled } from "@/lib/finance/reimbursement-receipt-gate";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";

import { ReimbursementLink } from "../reimbursement-link";

export default async function ClientStatementLayout({ children, params }: { children: ReactNode; params: Promise<{ clientId: string }> }) {
  const { practitioner } = await requirePractitionerWithStudio();
  if (!reimbursementReceiptEnabled() || practitioner.role !== "owner") return children;
  const { clientId } = await params;
  return (
    <>
      <ReimbursementLink href={reimbursementReceiptHref(clientId)} />
      {children}
    </>
  );
}
