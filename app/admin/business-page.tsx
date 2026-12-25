import "server-only";
import { PageFilters } from "@/components/admin/filters";
import { currenciesOf, type Book } from "@/lib/admin/business/definitions";
import { loadBook, pageClock, type LoadedBook } from "@/lib/admin/business/book-reads";
import { dayOf, readFilters, readView, type Filters, type RawParams, type View } from "@/lib/admin/business/period";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { CompareWithStripe, LoadSample, RemoveSample } from "./sample-controls";

export type AdminPageProps = { searchParams: Promise<RawParams> };
export async function openBusinessPage({ searchParams }: AdminPageProps, whole = false): Promise<LoadedBook & { filters: Filters; view: View; params: RawParams; compare: React.ReactNode; loadSample: React.ReactNode }> {
  await requirePlatformAdmin();
  const params = await searchParams;
  const filters = readFilters(params, await pageClock());
  const view = readView(params.view);
  const loaded = await loadBook(filters, whole ? "lifetime" : view);
  return { ...loaded, filters, view, params, compare: loaded.book.mode === "sample" ? <RemoveSample /> : <CompareWithStripe />, loadSample: <LoadSample /> };
}
export function BusinessFilters({ book, filters: { period, currency }, withMoney }: { book: Book; filters: Filters; withMoney?: boolean }) {
  return <PageFilters withMoney={withMoney} period={period.key} from={period.from} to={period.to} currency={currency} currencies={currenciesOf(book)} today={dayOf(book.now)} />;
}
