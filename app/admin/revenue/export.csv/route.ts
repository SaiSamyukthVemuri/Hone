import { businessCsv } from "@/lib/admin/business/csv-response";
import { findTransactions, readTransactionQuery, transactionsCsv } from "@/lib/admin/business/transactions";

export const dynamic = "force-dynamic";
export const GET = (request: Request) =>
  businessCsv(request, "hone-transactions", ({ book, filters, params }) => transactionsCsv(book, findTransactions(book, filters, readTransactionQuery(params))));
