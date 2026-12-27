import { useCallback, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";

// Constraint: a refresh can take an open checkout off the page, so it waits until the answer was read.
export function useRefreshOnClose() {
  const router = useRouter();
  const wanted = useRef(false);
  useEffect(() => () => { if (wanted.current) router.refresh(); }, [router]);
  return useCallback(() => { wanted.current = true; }, []);
}
