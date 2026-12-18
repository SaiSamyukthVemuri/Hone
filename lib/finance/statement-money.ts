import { formatMoney, type PaymentCurrency } from "@/lib/billing/payment-jurisdiction";

export function formatStatementMoney(cents: number, currency: PaymentCurrency | null): string {
  const base = formatMoney(cents, currency);
  return base.replace(/^(-?\$)(\d+)(\.\d{2})/, (_m, head: string, whole: string, frac: string) => `${head}${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${frac}`);
}

export function splitCurrency(text: string): { amount: string; unit: string | null } {
  const m = /^(.*\d) ([A-Z]{3})$/.exec(text);
  return m ? { amount: m[1], unit: m[2] } : { amount: text, unit: null };
}

export function formatClock12h(hhmm: string): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  if (!m) return hhmm;
  const h = Number(m[1]);
  if (h > 23) return hhmm;
  return `${h % 12 === 0 ? 12 : h % 12}:${m[2]} ${h < 12 ? "AM" : "PM"}`;
}
