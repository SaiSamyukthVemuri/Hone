"use client";

import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext, SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { createContext, useContext, useEffect, useState, useTransition, type ComponentProps, type FormEvent, type ReactNode } from "react";

import { spinnerClasses } from "@/components/ui/spinner";
import { cx } from "@/components/ui/control-base";

// A GET form that acknowledges its own submission (HON-109, Analytics and the Statements month picker).
//
// THE PROBLEM, MEASURED
// ---------------------
// A native `<form method="get">` is a full document navigation. The old page stays painted and inert until the NEW page's first paint, so the person
// gets no acknowledgement for the whole server read: 0.8 to 1.3 s median, every run over the 100 ms budget, on the Analytics period form, the
// Waitlist capacity form and every control built on one. `useFormStatus` cannot help: it only reports a form ACTION (a function), and a native GET
// form has none, so a PendingButton inside such a form never showed busy.
//
// WHAT THIS DOES
// --------------
// It keeps the form a real GET form (action + method stay, so it still works without script and the submitted names and values are exactly the ones
// the page's strict parser reads), and on submit it performs the same navigation through the client router inside a transition. The transition's
// pending flag is shared with the submit controls inside it through a context, so a control can show busy in the same frame as the press.
//
// WHAT IT DOES NOT DO
// -------------------
// It does not change what is requested: the URL is built from the form's own successful controls exactly as the browser would (`FormData`,
// urlencoded), so the request, the page and its access rules are unchanged. It does not delay anything and it adds no artificial wait.

const PendingGetFormContext = createContext(false);

const NATIVE_PENDING_MAX_MS = 15_000;

export function usePendingGetForm(): boolean {
  return useContext(PendingGetFormContext);
}

type FormProps = Omit<ComponentProps<"form">, "action" | "method" | "onSubmit"> & {
  action: string;
  children: ReactNode;
  /**
   * Keep the browser's own GET submission (a full document navigation) and only ADD the pending acknowledgement. Use it where the page's Back/Forward
   * form restoration is part of the design (the Statements month picker, HON-100): the request, the history entry and the restore are exactly the
   * browser's. The pending flag is set on submit and cleared if the page is restored from the back/forward cache.
   */
  native?: boolean;
};

export function PendingGetForm({ action, children, native = false, ...rest }: FormProps) {
  const router = useContext(AppRouterContext);
  const [routerPending, start] = useTransition();
  const [nativePending, setNativePending] = useState(false);
  const pending = routerPending || nativePending;
  // Read from the router contexts rather than usePathname()/useSearchParams(): outside a mounted app router (a server-render test) they are null and the key is constant.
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

/**
 * The submit control for a PendingGetForm whose look the call site already owns (a `className` string). While the form's navigation is in flight it is
 * disabled (the duplicate-submit guard), says `aria-busy`, and shows the app's one spinner mark in place of nothing: the label stays, the mark is added
 * beside it out of flow so the control never changes width. The live region says what is happening for a screen reader.
 */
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
