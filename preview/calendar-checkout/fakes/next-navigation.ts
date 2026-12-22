import { go, useHref } from "./route";

const router = { push: go, replace: go, refresh() {}, prefetch() {}, back() {}, forward() {} };

export const useRouter = () => router;
export const usePathname = () => useHref().split("?")[0];
export const useSearchParams = () => new URLSearchParams(useHref().split("?")[1] ?? "");
export const useParams = () => ({});
export function redirect(to: string): never {
  go(to);
  throw new Error("redirect");
}
export function notFound(): never {
  throw new Error("not found");
}
