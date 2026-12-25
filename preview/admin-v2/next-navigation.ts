export const usePathname = () => new URLSearchParams(location.search).get("page") ?? "/admin";
export const useSearchParams = () => { const q = new URLSearchParams(location.search); q.delete("page"); return q; };
export const useRouter = () => ({ push: () => undefined, refresh: () => undefined });
export const redirect = () => undefined;
export const notFound = () => undefined;
