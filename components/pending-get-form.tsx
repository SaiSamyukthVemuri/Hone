"use client";

import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext, SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { createContext, useContext, useEffect, useState, useTransition, type ComponentProps, type FormEvent, type ReactNode } from "react";

import { spinnerClasses } from "@/components/ui/spinner";
import { cx } from "@/components/ui/control-base";

const PendingGetFormContext = createContext(false);

const NATIVE_PENDING_MAX_MS = 15_000;

export function usePendingGetForm(): boolean {
  return useContext(PendingGetFormContext);
}

type FormProps = Omit<ComponentProps<"form">, "action" | "method" | "onSubmit"> & {
  action: string;
  children: ReactNode;
  native?: boolean;
};

export function PendingGetForm({ action, children, native = false, ...rest }: FormProps) {
  const router = useContext(AppRouterContext);
  const [routerPending, start] = useTransition();
  const [nativePending, setNativePending] = useState(false);
  const pending = routerPending || nativePending;
  const appliedAddress = `${useContext(PathnameContext) ?? ""}?${useContext(SearchParamsContext)?.toString() ?? ""}`;
  useEffect(() => {
    if (!native) return;
    const restored = (e: PageTransitionEvent) => { if (e.persisted) setNativePending(false); };
    window.addEventListener("pageshow", restored);
    return () => window.removeEventListener("pageshow", restored);
  }, [native]);
  useEffect(() => {
    if (!native || !nativePending) return;
    const clear = () => setNativePending(false);
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") clear(); };
    const timer = window.setTimeout(clear, NATIVE_PENDING_MAX_MS);
    document.addEventListener("keydown", onKey);
    return () => { window.clearTimeout(timer); document.removeEventListener("keydown", onKey); };
  }, [native, nativePending]);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | HTMLInputElement | null;
    if (submitter && (submitter.hasAttribute("formaction") || submitter.hasAttribute("formtarget") || submitter.hasAttribute("formmethod"))) return;
    if (native) {
      setNativePending(true);
      return;
    }
    if (!router) return;
    if (pending) {
      event.preventDefault();
      return;
    }
    event.preventDefault();
    const data = new FormData(event.currentTarget, submitter);
    const query = new URLSearchParams();
    for (const [name, value] of data) if (typeof value === "string") query.append(name, value);
    const qs = query.toString();
    start(() => {
      router.push(qs ? `${action}?${qs}` : action);
    });
  }

  return (
    <PendingGetFormContext.Provider value={pending}>
      <form key={appliedAddress} {...rest} action={action} method="get" onSubmit={onSubmit} onInput={() => { if (native && nativePending) setNativePending(false); }} aria-busy={pending || undefined}>
        {children}
      </form>
    </PendingGetFormContext.Provider>
  );
}

export function PendingSubmit({ children, className, pendingLabel = "Loading…", disabled = false }: { children: ReactNode; className?: string; pendingLabel?: string; disabled?: boolean }) {
  const pending = usePendingGetForm();
  return (
    <button type="submit" disabled={pending || disabled} aria-busy={pending || undefined} data-pending={pending ? "true" : undefined} className={cx("relative", className)}>
      <span className={pending ? "opacity-0" : undefined}>{children}</span>
      {pending ? <span data-pending-mark="true" aria-hidden="true" className={cx("pointer-events-none absolute inset-0 m-auto", spinnerClasses("sm"))} /> : null}
      <span role="status" className="sr-only">{pending ? pendingLabel : ""}</span>
    </button>
  );
}
