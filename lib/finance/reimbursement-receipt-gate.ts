import "server-only";

export function reimbursementReceiptEnabled(): boolean {
  return process.env.HONE_REIMBURSEMENT_RECEIPT_ENABLED === "true";
}
