"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { globalSearchAction } from "./global-search-actions";
import { Presence } from "@/components/motion/presence";
import { cx } from "@/components/ui/control-base";
import { spinnerClasses } from "@/components/ui/spinner";
import {
  groupResults,
  sanitizeQuery,
  SEARCH_MIN_CHARS,
  type SearchResult,
} from "@/lib/search/global-search";
import { useGettingStartedCompleteOnOpen } from "./use-getting-started-complete";

const TYPING_PAUSE_MS = 45;

type SearchResponse = Awaited<ReturnType<typeof globalSearchAction>>;

export function GlobalSearch({
  variant,
  role,
  shortcuts,
}: {
  variant: "desktop" | "mobile";
  role: string;
  shortcuts: SearchResult[];
}) {
  const [open, setOpen] = useState(false);
  const setupComplete = useGettingStartedCompleteOnOpen(open, role === "owner");
  const [query, setQuery] = useState("");
  const [answers, setAnswers] = useState<Record<string, SearchResponse>>({});
  const trimmed = sanitizeQuery(query);
  const term = trimmed.length < SEARCH_MIN_CHARS ? "" : trimmed;
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(e: PointerEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  const searchSession = useRef(0);
  const wantedRef = useRef("");
  const lastTermRef = useRef("");
  const askFromRef = useRef(0);
  const askingRef = useRef(false);

  // Constraint: one search runs at a time. Text typed meanwhile is searched next, and only the latest text.
  async function ask() {
    if (askingRef.current) return;
    askingRef.current = true;
    while (wantedRef.current) {
      const wait = askFromRef.current - Date.now();
      if (wait > 0) {
        await new Promise((resolve) => setTimeout(resolve, wait));
        continue;
      }
      const session = searchSession.current;
      const asked = wantedRef.current;
      const response = await globalSearchAction(asked).catch(() => ({ ok: false } as const));
      if (searchSession.current === session && wantedRef.current === asked) {
        wantedRef.current = "";
        setAnswers((known) => ({ ...known, [asked]: response }));
      }
    }
    askingRef.current = false;
  }

  // Constraint: Clearing or closing invalidates pending reads even when the user retypes the same query.
  const searchReset = !open || term === "";
  useEffect(() => {
    if (!searchReset) return;
    searchSession.current += 1;
    setAnswers({});
  }, [searchReset]);

  const answered = answers[term]?.ok === true;
  useEffect(() => {
    // Constraint: the first text is searched at once, later text after a short pause, to spare a search per letter.
    askFromRef.current = lastTermRef.current ? Date.now() + TYPING_PAUSE_MS : 0;
    lastTermRef.current = open ? term : "";
    wantedRef.current = !open || answered ? "" : term;
    void ask();
    return () => {
      wantedRef.current = "";
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [term, open]);

  const close = () => {
    setOpen(false);
    setQuery("");
  };

  const router = useRouter();
  const [navPending, startNav] = useTransition();
  const [navLabel, setNavLabel] = useState<string | null>(null);
  const navLockRef = useRef(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const desktopInputRef = useRef<HTMLInputElement>(null);
  const suppressOpenRef = useRef(false);

  useEffect(() => {
    if (!navPending) navLockRef.current = false;
  }, [navPending]);

  function navigate(
    e: React.MouseEvent<HTMLAnchorElement>,
    href: string,
    label: string,
  ) {
    if (
      e.defaultPrevented ||
      e.button !== 0 ||
      e.metaKey ||
      e.ctrlKey ||
      e.shiftKey ||
      e.altKey
    ) {
      return;
    }
    if (navLockRef.current) {
      e.preventDefault();
      return;
    }
    e.preventDefault();
    setNavLabel(label);
    close();
    const restore: HTMLElement | null =
      variant === "desktop" ? desktopInputRef.current : triggerRef.current;
    if (restore && document.activeElement !== restore) {
      if (variant === "desktop") suppressOpenRef.current = true;
      restore.focus();
    }
    const target = new URL(href, window.location.href);
    const samePage =
      target.pathname === window.location.pathname &&
      target.search === window.location.search;
    if (samePage && target.hash !== window.location.hash) {
      router.push(href);
      return;
    }
    if (samePage) {
      return;
    }
    navLockRef.current = true;
    startNav(() => {
      router.push(href);
    });
  }

  const navMark = navPending ? (
    <span
      data-nav-pending="true"
      aria-hidden="true"
      className={cx(
        "pointer-events-none absolute right-3 top-1/2 -translate-y-1/2",
        spinnerClasses("sm"),
      )}
    />
  ) : null;
  const navStatus = (
    <span role="status" className="sr-only">
      {navPending && navLabel ? `Opening ${navLabel}…` : ""}
    </span>
  );

  const pages = setupComplete ? shortcuts.filter((r) => r.href !== "/getting-started") : shortcuts;
  const current: SearchResponse | undefined = term ? answers[term] : { ok: true, results: pages };
  const pending = !current;
  // Security: Only the shared, role-safe navigation links can be matched before the server replies.
  const { results, clientsTruncated, referenceTruncated } = current?.ok
    ? current
    : { results: pending ? pages.filter((r) => r.type === "page" && r.title.toLowerCase().includes(term.toLowerCase())) : [] };
  const groups = groupResults(results);
  const panel = (
    <Presence returnFocus={variant === "mobile"}>
      {open && (
        <div
          data-motion="menu"
          data-motion-from={variant === "mobile" ? "top-right" : undefined}
          className={
            variant === "desktop"
              ? "absolute left-0 right-0 top-full z-40 mt-2 max-h-[70vh] overflow-y-auto rounded-lg border border-neutral-200 bg-white p-2 text-sm shadow-lg dark:border-neutral-800 dark:bg-neutral-950"
              :
                "fixed inset-x-3 top-16 z-40 max-h-[75vh] overflow-y-auto rounded-lg border border-neutral-200 bg-white p-2 text-sm shadow-lg dark:border-neutral-800 dark:bg-neutral-950"
          }
        >
          {variant === "mobile" && (
            <div className="mb-2 flex items-center gap-2">
              <input
                ref={inputRef}
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search clients, appointments, settings..."
                aria-label="Search Hone"
                className="min-h-[44px] w-full rounded-md border border-neutral-300 bg-transparent px-3 py-2 text-base outline-none focus:border-neutral-900 dark:border-neutral-700 dark:focus:border-neutral-100"
              />
              <button
                type="button"
                onClick={close}
                className="min-h-[44px] rounded-md px-2 text-sm text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-100"
              >
                Close
              </button>
            </div>
          )}
          {pending && (
            <p role="status" className="px-3 py-3 text-neutral-500">Searching…</p>
          )}
          {current && !current.ok ? (
            <div role="alert" className="px-3 py-3 text-neutral-500">
              <p>Search could not be loaded.</p>
              <p className="mt-1 text-xs">Try again in a moment.</p>
            </div>
          ) : !pending && groups.length === 0 && !clientsTruncated && !referenceTruncated ? (
            <div className="px-3 py-3 text-neutral-500">
              <p>No results found.</p>
              <p className="mt-1 text-xs">
                Try a client name, phone, appointment, an emailed appointment reference, treatment area, lot number,
                or a setting like &ldquo;reminders&rdquo; or &ldquo;hours&rdquo;.
              </p>
            </div>
          ) : (
            <>
              {referenceTruncated && (
                <p role="status" className="px-3 py-1.5 text-xs text-neutral-500">
                  This appointment reference was not searched in full. Try the client&apos;s name.
                </p>
              )}
              {clientsTruncated && (
                <p role="status" className="px-3 py-1.5 text-xs text-neutral-500">
                  Showing the first client matches. Refine your search to find more.
                </p>
              )}
              {groups.map((group) => (
                <div key={group.label} className="mb-1">
                  <p className="px-3 pb-0.5 pt-1.5 text-[11px] font-medium uppercase tracking-wider text-neutral-500">
                    {group.label}
                  </p>
                  {group.results.map((result) => (
                    <Link
                      key={result.id}
                      href={result.href}
                      onClick={(e) => navigate(e, result.href, result.title)}
                      className="flex min-h-[44px] flex-col justify-center rounded-md px-3 py-1.5 hover:bg-neutral-100 dark:hover:bg-neutral-900"
                    >
                      <span className="flex items-baseline justify-between gap-2">
                        <span className="truncate font-medium">{result.title}</span>
                        <span className="flex shrink-0 items-center gap-1.5 text-xs text-neutral-500">
                          {result.badge && (
                            <span className="rounded-full bg-neutral-100 px-1.5 py-0.5 capitalize dark:bg-neutral-900">
                              {result.badge.replace("_", " ")}
                            </span>
                          )}
                          {result.date}
                        </span>
                      </span>
                      {result.subtitle && (
                        <span className="truncate text-xs text-neutral-500">
                          {result.subtitle}
                        </span>
                      )}
                    </Link>
                  ))}
                </div>
              ))}
            </>
          )}
          {query.length > 0 && query.length < SEARCH_MIN_CHARS && (
            <p className="px-3 pb-1 text-xs text-neutral-400">
              Keep typing to search…
            </p>
          )}
        </div>
      )}
    </Presence>
  );

  if (variant === "desktop") {
    return (
      <div ref={rootRef} className="relative w-36 min-w-[7rem] lg:w-48">
        <input
          type="search"
          value={query}
          ref={desktopInputRef}
          onClick={() => setOpen(true)}
          onFocus={() => {
            if (suppressOpenRef.current) {
              suppressOpenRef.current = false;
              return;
            }
            setOpen(true);
          }}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          placeholder="Search clients, appointments, notes..."
          aria-label="Search Hone"
          className="min-h-[40px] w-full rounded-md border border-neutral-300 bg-transparent px-3 py-1.5 text-sm outline-none placeholder:text-neutral-400 focus:border-neutral-900 dark:border-neutral-700 dark:focus:border-neutral-100"
        />
        {navMark}
        {navStatus}
        {panel}
      </div>
    );
  }

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        aria-label="Search Hone"
        aria-expanded={open}
        onClick={() => {
          setOpen((v) => !v);
          setTimeout(() => inputRef.current?.focus(), 0);
        }}
        className="relative flex min-h-[44px] min-w-[44px] items-center justify-center rounded-md hover:bg-neutral-100 dark:hover:bg-neutral-900"
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          className={cx("h-5 w-5", navPending && "opacity-0")}
        >
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.5-3.5" />
        </svg>
        {navPending && (
          <span
            data-nav-pending="true"
            aria-hidden="true"
            className={cx(
              "pointer-events-none absolute inset-0 m-auto",
              spinnerClasses("sm"),
            )}
          />
        )}
      </button>
      {navStatus}
      {panel}
    </div>
  );
}
