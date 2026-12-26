"use client";

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

// Constraint: a form keeps what was typed when the view switches, so its elements move and are not rebuilt.
export function Movable({ to, children }: { to: HTMLElement | null; children: ReactNode }) {
  const home = useRef<HTMLDivElement>(null);
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const el = document.createElement("div");
    el.className = "contents";
    setHost(el);
  }, []);
  useLayoutEffect(() => {
    if (!host) return;
    (to ?? home.current)?.append(host);
    return () => host.remove();
  }, [host, to]);
  return <div ref={home} className="contents">{host && createPortal(children, host)}</div>;
}
