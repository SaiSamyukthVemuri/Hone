import "server-only";
import { cache } from "react";
import { attentionRows, type AttentionRow } from "../attention";
import { loadOverview } from "../attention-reads";
import { loadBook, loadSample, pageClock } from "./book-reads";
import { standingAt } from "./definitions";
import { countText, moneyText } from "./format";
import { readFilters } from "./period";
import type { Sample } from "./sample";

const owedText = (changes: Iterable<{ state: string; monthlyCents: number | null; currency: string }>): string | null => {
  const late = [...changes].filter((c) => c.state === "past_due");
  const currencies = new Set(late.map((c) => c.currency));
  return late.length === 0 || currencies.size !== 1 || late.some((c) => c.monthlyCents === null) ? null : moneyText(late.reduce((sum, c) => sum + c.monthlyCents!, 0));
};

export function sampleAttention({ book, receipts, invitations }: Sample): AttentionRow[] {
  const at = standingAt(book, Date.parse(book.now));
  const late = [...at.values()].filter((c) => c.state === "past_due").length;
  const left = Math.round((Date.parse(invitations[0]!.expiresAt) - Date.parse(book.now)) / 86_400_000);
  return [
    { key: "receipts", tone: "danger", title: "Receipt emails failed", detail: `${countText(receipts.length, "receipt")} across ${countText(new Set(receipts.map((r) => r.studioId)).size, "studio")}`, action: "Review receipts", href: "/admin/ops-alerts" },
    { key: "unpaid", tone: "warning", title: "Payments past due", detail: `${countText(late, "studio")} owe ${owedText(at.values())}`, action: "Review billing", href: "/admin/subscriptions?show=past_due" },
    { key: "lapses", tone: "warning", title: "Invitations expiring", detail: `${countText(invitations.length, "owner")} have ${left} days left`, action: "View alerts", href: "/admin/ops-alerts" },
  ];
}

export const loadAttentionRows = cache(async (): Promise<{ rows: AttentionRow[]; unread: string[] }> => {
  const sample = await loadSample();
  if (sample) return { rows: sampleAttention(sample), unread: [] };
  const [{ attention, unread }, { book }] = await Promise.all([loadOverview(), loadBook(readFilters({}, await pageClock()))]);
  return { rows: attentionRows(attention, owedText(standingAt(book, Date.parse(book.now)).values())), unread };
});
