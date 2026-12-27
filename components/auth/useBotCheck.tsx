"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { BOT_CHECK_SCRIPT } from "@/lib/auth/bot-check";

type Turnstile = {
  render: (box: HTMLElement, options: Record<string, unknown>) => string;
  reset: (id: string) => void;
  remove: (id: string) => void;
};
declare global {
  interface Window {
    turnstile?: Turnstile;
  }
}

const WAIT_FOR_TOKEN_MS = 10_000;
let loading: Promise<Turnstile> | null = null;

function loadTurnstile(): Promise<Turnstile> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  loading ??= new Promise<Turnstile>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = BOT_CHECK_SCRIPT;
    script.async = true;
    script.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error("turnstile")));
    script.onerror = () => reject(new Error("turnstile"));
    document.head.appendChild(script);
  }).catch((error) => {
    loading = null;
    throw error;
  });
  return loading;
}

export function useBotCheck(siteKey: string | null | undefined) {
  const box = useRef<HTMLDivElement>(null);
  const widget = useRef<string | null>(null);
  const token = useRef<string | null>(null);
  const broken = useRef(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!siteKey) return;
    let gone = false;
    const settle = (value: string | null, bad: boolean) => {
      token.current = value;
      broken.current = bad;
      if (!gone) setFailed(bad);
    };
    loadTurnstile()
      .then((turnstile) => {
        if (gone || !box.current) return;
        widget.current = turnstile.render(box.current, {
          sitekey: siteKey,
          size: "flexible",
          callback: (value: string) => settle(value, false),
          "expired-callback": () => settle(null, false),
          "error-callback": () => settle(null, true),
        });
      })
      .catch(() => settle(null, true));
    return () => {
      gone = true;
      if (widget.current) window.turnstile?.remove(widget.current);
      widget.current = null;
      token.current = null;
    };
  }, [siteKey]);

  // Constraint: a token works once, so taking it starts the next check.
  const takeToken = useCallback(async (): Promise<string | undefined> => {
    if (!siteKey) return undefined;
    const until = Date.now() + WAIT_FOR_TOKEN_MS;
    while (!token.current && !broken.current && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
    const taken = token.current ?? undefined;
    token.current = null;
    if (widget.current) window.turnstile?.reset(widget.current);
    return taken;
  }, [siteKey]);

  const botCheck = siteKey ? (
    <div className="mb-4">
      <div ref={box} />
      {failed && (
        <p role="alert" className="text-sm">
          The security check did not load. Turn off your ad blocker for this page, then reload it.
        </p>
      )}
    </div>
  ) : null;

  return { botCheck, takeToken };
}
