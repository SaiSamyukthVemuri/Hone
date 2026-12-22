import { StrictMode, useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";

import CalendarPage from "@/app/(app)/calendar/page";
import { APP_MAIN_FULL } from "@/lib/calendar/page-width";

import { Checkout, CHECKOUT_SCENES } from "./checkout";
import { go, settled, useHref } from "./fakes/route";
import "./preview.css";

const VIEWS = [["/calendar?view=day", "Day"], ["/calendar?view=week&layout=grid", "Week"], ["/calendar?view=week", "Week by person"], ["/calendar?view=month", "Month"]] as const;

function Calendar({ href }: { href: string }) {
  const [page, setPage] = useState<ReactNode>(null);
  useEffect(() => {
    let live = true;
    const search = Object.fromEntries(new URLSearchParams(href.split("?")[1] ?? ""));
    Promise.all([CalendarPage({ searchParams: Promise.resolve(search) }), new Promise((r) => setTimeout(r, 120))]).then(([tree]) => {
      if (!live) return;
      setPage(tree);
      settled();
    }, (e: unknown) => {
      if (live) console.error(e);
    });
    return () => {
      live = false;
    };
  }, [href]);
  return <main id="main-content" className={APP_MAIN_FULL}>{page}</main>;
}

function App() {
  const href = useHref();
  const [path] = href.split("?");
  const scene = path!.startsWith("/checkout/") ? path!.slice("/checkout/".length) : null;
  const bare = href.includes("bare=1");
  return (
    <>
      {!bare && (
        <nav aria-label="Preview screens" className="flex flex-wrap gap-2 border-b border-neutral-200 bg-neutral-50 px-4 py-2 text-xs">
          {VIEWS.map(([to, label]) => <button key={to} type="button" className="min-h-9 rounded-md px-2 underline" onClick={() => go(to)}>{label}</button>)}
          {CHECKOUT_SCENES.map(([key, label]) => <button key={key} type="button" className="min-h-9 rounded-md px-2 underline" onClick={() => go(`/checkout/${key}`)}>{label}</button>)}
        </nav>
      )}
      {scene ? <Checkout scene={scene} /> : <Calendar href={href} />}
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
