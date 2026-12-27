"use client";

import { useEffect, useLayoutEffect, useState, useRef, type MouseEvent, type ReactNode } from "react";
import { ContentSwap } from "@/components/motion/content-swap";
import styles from "./portal-home.module.css";

const VIEWS = ["overview", "appointments", "care", "records", "payments", "profile", "notifications", "booking"] as const;
type View = typeof VIEWS[number];
type Panel = { label: string; body: ReactNode };
type Panels = Partial<Record<View, Panel>>;

const icons = {
  overview: <><path d="m3 10 9-7 9 7v11h-6v-7H9v7H3z"/></>,
  appointments: <><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/></>,
  care: <><path d="M20.8 8.6c0 4.6-8.8 10.5-8.8 10.5S3.2 13.2 3.2 8.6A4.6 4.6 0 0 1 12 6.8a4.6 4.6 0 0 1 8.8 1.8z"/></>,
  records: <><path d="M6 3h8l4 4v14H6zM14 3v5h5M9 12h6M9 16h6"/></>,
  payments: <><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 10h18M7 15h3"/></>,
  profile: <><circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/></>,
  notifications: <><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/></>,
  booking: <><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/></>,
};

function Icon({ name }: { name: View }) {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{icons[name]}</svg>;
}

function viewFor(value: unknown, panels: Panels): View {
  return VIEWS.find(view => value === view && panels[view]) ?? "overview";
}

export function PortalViews({ initialView, panels, header, greeting, contact, count, visitBookingHref }: {
  initialView?: string | string[];
  panels: Panels;
  header?: ReactNode;
  greeting?: ReactNode;
  contact?: ReactNode;
  count?: number;
  visitBookingHref?: string | null;
}) {
  const initial = viewFor(initialView, panels);
  const [view, setView] = useState(initial);
  const [visited, setVisited] = useState<Set<View>>(() => new Set([initial]));
  const target = useRef<string | null>(null);
  const nav = useRef<HTMLElement>(null);
  const [navigation, setNavigation] = useState(0);

  useEffect(() => {
    function syncLocation(moveFocus: boolean) {
      const url = new URL(window.location.href);
      const recordsAnchor = ["#forms-to-sign", "#portal-tasks", "#portal-payment", "#add-card"].includes(url.hash);
      const cardAnchor = url.hash === "#portal-payment" || url.hash === "#add-card";
      const next = cardAnchor && panels.payments
        ? "payments" : recordsAnchor ? "records" : viewFor(url.searchParams.get("view"), panels);
      setVisited(previous => previous.has(next) ? previous : new Set([...previous, next]));
      setView(next);
      if (moveFocus || recordsAnchor) {
        target.current = cardAnchor ? "portal-payment" : recordsAnchor ? url.hash.slice(1) : `view-${next}`;
        setNavigation(previous => previous + 1);
      }
    }
    syncLocation(false);
    const onNavigate = () => syncLocation(true);
    window.addEventListener("popstate", onNavigate);
    window.addEventListener("hashchange", onNavigate);
    return () => {
      window.removeEventListener("popstate", onNavigate);
      window.removeEventListener("hashchange", onNavigate);
    };
  }, [panels]);

  useLayoutEffect(() => {
    const id = target.current;
    if (!id) return;
    target.current = null;
    const el = document.getElementById(id) ?? document.getElementById(`view-${view}`);
    if (el) {
      el.tabIndex = -1;
      el.focus({ preventScroll: true });
      el.scrollIntoView({ block: "nearest" });
    }
  }, [view, navigation]);

  useLayoutEffect(() => {
    const strip = nav.current;
    const current = strip?.querySelector("[aria-current]")?.getBoundingClientRect();
    if (!strip || !current) return;
    const box = strip.getBoundingClientRect();
    strip.scrollLeft += current.left + current.width / 2 - box.left - box.width / 2;
  }, [view]);

  function navigate(event: MouseEvent<HTMLElement>) {
    if (event.defaultPrevented || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[data-portal-nav]") : null;
    if (!link) return;
    const url = new URL(link.href);
    const next = viewFor(url.searchParams.get("view"), panels);
    event.preventDefault();
    if (window.location.href !== url.href) window.history.pushState(null, "", url);
    setVisited(previous => previous.has(next) ? previous : new Set([...previous, next]));
    setView(next);
    target.current = url.hash.slice(1) || `view-${next}`;
    setNavigation(previous => previous + 1);
  }

  return (
    <div onClick={navigate}>
      {header && <header className={styles.mast}>
        <div className={styles.wrap}>
          {header}
          {panels.booking && <a className={styles.primaryLink} data-portal-nav={view === "booking" || !visitBookingHref ? true : undefined}
            href={view === "booking" ? "/portal" : visitBookingHref ?? "/portal?view=booking"}>
            <Icon name={view === "booking" ? "overview" : "booking"} />
            {view === "booking" ? "My portal" : panels.booking.label}
          </a>}
        </div>
      </header>}
      <div className={styles.wrap} id="portal-content" tabIndex={-1}>
        {greeting}
        <div className={styles.layout}>
          <aside className={styles.side}>
            <span className={styles.eyebrow}>My account</span>
            <nav ref={nav} aria-label="Client portal" className={styles.nav}>
              {VIEWS.map(key => key !== "booking" && panels[key] && (
                <a key={key} data-portal-nav href={key === "overview" ? "/portal" : `/portal?view=${key}`} aria-current={key === view ? "page" : undefined}>
                  <Icon name={key} />{panels[key].label}
                  {key === "appointments" && count !== undefined && <small aria-hidden="true">{count}</small>}
                </a>
              ))}
            </nav>
            {contact}
          </aside>
          {VIEWS.map(key => {
            const panel = panels[key];
            if (!panel || (key !== view && (!visited.has(key) || (key === "appointments" || key === "overview" || key === "care")))) return null;
            return <ContentSwap reveal swapKey={key === view ? "shown" : "hidden"} id={`view-${key}`} key={key} hidden={key !== view} tabIndex={-1} aria-label={panel.label}>
              <div className={styles.pageHead}>
                <h2>{key === "overview" ? "Your visits" : panel.label}</h2>
                {key === "overview" && <p>Everything you need before and after your appointment.</p>}
              </div>
              {panel.body}</ContentSwap>;
          })}
        </div>
      </div>
    </div>
  );
}
