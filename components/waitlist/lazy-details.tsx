"use client";

import { Suspense, use, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps, type ReactNode } from "react";

type Gate = { open: () => void; promise: Promise<void> };

function openGate(): Gate {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => { open = resolve; });
  return { open, promise };
}

const SETTLED: Promise<void> = Object.assign(Promise.resolve(), { status: "fulfilled" as const, value: undefined });

function BodyGate({ promise }: { promise: Promise<void> }): null {
  use(promise);
  return null;
}

const noopSubscribe = () => () => undefined;

type Props = Omit<ComponentProps<"details">, "children" | "open"> & {
  summary: ReactNode;
  children: ReactNode;
};

export function LazyDetails({ summary, children, onToggle, onFocus, onPointerEnter, ...rest }: Props) {
  const ref = useRef<HTMLDetailsElement>(null);
  // The gate exists ONLY while the page is hydrating. `useSyncExternalStore` answers true for the server render and for hydration, and false for a
  // component mounted on the client afterwards (a new entry, a filter soft-navigation, a row that scrolled into a refreshed list): that row renders
  // its body at once, because there is no server HTML for it to leave dehydrated and a gate would only hide a body the person can already see.
  const hydrating = useSyncExternalStore(noopSubscribe, () => false, () => true);
  const [gate] = useState<Gate | null>(() => (typeof window === "undefined" || !hydrating ? null : openGate()));
  const [reached, setReached] = useState(false);
  const firstChildren = useRef(children);
  const refreshed = firstChildren.current !== children;
  if (refreshed) gate?.open();
  const reach = () => {
    if (!reached) setReached(true);
    gate?.open();
  };
  useEffect(() => {
    if (ref.current?.open || refreshed) {
      setReached(true);
      gate?.open();
    }
  }, [gate, refreshed]);

  const promise = gate === null || reached || refreshed ? SETTLED : gate.promise;
  const body = useMemo(
    () => (
      <Suspense fallback={null}>
        <BodyGate promise={promise} />
        {children}
      </Suspense>
    ),
    [promise, children],
  );

  return (
    <details
      {...rest}
      ref={ref}
      onToggle={(e) => { reach(); onToggle?.(e); }}
      onFocus={(e) => { reach(); onFocus?.(e); }}
      onPointerEnter={(e) => { reach(); onPointerEnter?.(e); }}
    >
      {summary}
      {body}
    </details>
  );
}
