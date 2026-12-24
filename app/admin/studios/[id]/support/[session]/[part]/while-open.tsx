"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";

const EVERY = 10_000;

// Security: after Stop, or two checks without an answer, the part leaves a screen that already shows it.
export function WhileOpen({ at, ask, to, children }: { at: string; ask: string; to: string; children: ReactNode }) {
  const router = useRouter();
  const [state, setState] = useState<"open" | "over" | "unknown">("open");
  useEffect(() => {
    let missed = 0, done = false;
    const stop = () => {
      done = true;
      clearTimeout(end);
      clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
    const over = () => {
      if (done) return;
      stop();
      setState("over");
      router.replace(to);
    };
    const check = async () => {
      if (Date.now() >= Date.parse(at)) return over();
      try {
        const answer = await fetch(ask, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(EVERY - 1_000) });
        if (answer.status === 404) return over();
        const open = answer.ok ? ((await answer.json()) as { open?: unknown }).open : null;
        if (open === false) return over();
        if (open !== true) throw new Error("no_answer");
        missed = 0;
      } catch {
        if (done || ++missed < 2) return;
        stop();
        setState("unknown");
      }
    };
    const end = setTimeout(over, Math.max(0, Date.parse(at) - Date.now()));
    const timer = setInterval(check, EVERY);
    document.addEventListener("visibilitychange", check);
    void check();
    return stop;
  }, [at, ask, to, router]);
  if (state === "open") return <>{children}</>;
  return <p role="status" className="text-sm">{state === "over" ? "This access is over." : "Hone could not check if this is still allowed. Reload the page."}</p>;
}
