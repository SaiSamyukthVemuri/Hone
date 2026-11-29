"use client";

import { Suspense, use, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps, type ReactNode } from "react";

// A <details> whose BODY is hydrated only when the person reaches for it (HON-109, Waitlist hydration reduction).
//
// THE PROBLEM, MEASURED
// ---------------------
// The Waitlist page renders ~66 rows, and each row carries its availability form, its text-consent form, its action forms, its remove form and an
// invite composer, every one a client component with server-action references, all inside a CLOSED <details>. The browser had to hydrate all of them
// before the page answered a press: 385 interactive elements, and a cold press waited 128-144 ms (Chromium) and 248-298 ms (WebKit) for any cue.
//
// WHAT THIS DOES
// --------------
// The server renders the body exactly as before, so the markup, the no-script behaviour and every form (a native multipart POST to its server action)
// are unchanged. On the client the body sits inside a Suspense boundary whose first child suspends until the row is "reached" (pointer over it, focus
// on its summary, a toggle, or already open). A boundary that suspends during hydration is LEFT DEHYDRATED: React keeps the server HTML, hydrates
// nothing under it, and hydrates it only when the gate opens, or earlier if the person presses something inside it (React hydrates the boundary and
// replays the event). Nothing is hidden: the content is never replaced by a fallback.
//
// WHAT IT DOES NOT DO
// -------------------
// It does not change what is rendered, requested, authorised or submitted, and it does not delay anything the person asked for. On the server the gate
// is a settled promise, so the server render never suspends.
//
// WHAT IT RELIES ON
// -----------------
// The children's identity changes ONLY when the server sends a new tree (a server action's refresh, a navigation). The refresh test below compares the
// first-render children with the current ones, so a parent that rebuilt this element's children on every client render would open every gate at once
// and quietly undo the laziness. The Waitlist page is a server component, so its row elements are stable between refreshes.

type Gate = { open: () => void; promise: Promise<void> };

function openGate(): Gate {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => { open = resolve; });
  return { open, promise };
}

// A thenable `use()` reads synchronously: the server (and an already-reached row) must not suspend.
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
  // THE REFRESH. A server action revalidates the page and Next applies the new tree in a TRANSITION. A row nobody has reached still holds a gate that
  // never settles, and a transition that suspends is never committed: the action ran, the stored result is right, and the screen keeps the OLD tree
  // (the owner records SMS consent and the row never says so). The gate exists to leave the FIRST render's server HTML dehydrated, so once the server
  // has sent this row new children it has done its job: the row is treated as reached from that render on, here and in the effect below.
  const firstChildren = useRef(children);
  const refreshed = firstChildren.current !== children;
  // React retries a dehydrated row at a higher priority with the row's OLD props (this very gate), and only then lets the transition commit, so the
  // gate itself has to open the moment new server output is seen. Opening it is idempotent and has no effect other than letting that retry hydrate.
  if (refreshed) gate?.open();
  const reach = () => {
    if (!reached) setReached(true);
    gate?.open();
  };
  // A row restored already open (back/forward, find-in-page) is reached from the start.
  useEffect(() => {
    if (ref.current?.open || refreshed) {
      setReached(true);
      gate?.open();
    }
  }, [gate, refreshed]);

  // MEMOISED ON PURPOSE. The snapshot above flips from "hydrating" to "not" once hydration commits, which re-renders this component. A re-render that
  // builds a NEW <Suspense> element hands a still-dehydrated boundary new props, and React answers by client-rendering it: the gate suspends, the
  // fallback is null, and the server HTML of the row body is thrown away. The same element is returned until the gate or the children really change.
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
