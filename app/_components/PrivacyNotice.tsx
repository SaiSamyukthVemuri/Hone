"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { SwitchRow } from "@/components/ui/switch";
import { saveBrowserChoice } from "@/lib/tracking-consent/browser-choice";
import { useBrowserConsent } from "@/lib/tracking-consent/use-browser-consent";

const OPEN = "hone:open-cookie-preferences";
export const GPC_NOTE = "Your browser sends the Global Privacy Control signal, so analytics stays off.";

export function CookiePreferencesButton({ className }: { className?: string }) {
  return <button type="button" className={className} onClick={() => window.dispatchEvent(new Event(OPEN))}>Cookie preferences</button>;
}

export function PrivacyNotice() {
  const consent = useBrowserConsent();
  const [view, setView] = useState<"closed" | "preferences">("closed");
  const [analytics, setAnalytics] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const opener = useRef<HTMLElement | null>(null);

  function showPreferences() {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setAnalytics(consent === "analytics");
    setView("preferences");
  }
  useEffect(() => {
    window.addEventListener(OPEN, showPreferences);
    return () => window.removeEventListener(OPEN, showPreferences);
  });
  useEffect(() => {
    if (view === "preferences") heading.current?.focus();
  }, [view]);

  function close() {
    setView("closed");
    if (opener.current?.isConnected) opener.current.focus();
  }
  function save(allow: boolean) {
    saveBrowserChoice(allow ? ["analytics"] : []);
    close();
  }

  const preferences = view === "preferences";
  if (!preferences && consent !== "unanswered") return null;
  const blocked = consent === "blocked_by_browser";

  return (
    <section
      aria-labelledby="privacy-notice-title"
      data-testid="privacy-notice"
      onKeyDown={(e) => { if (e.key === "Escape" && preferences) close(); }}
      className="fixed inset-x-3 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-[45] max-h-[calc(100dvh-1.5rem)] overflow-y-auto rounded-xl border border-line bg-white p-4 text-fg shadow-lift sm:right-auto sm:left-4 sm:w-[23rem] print:hidden"
    >
      <h2 id="privacy-notice-title" ref={heading} tabIndex={-1} className="text-base font-semibold outline-hidden">
        {preferences ? "Cookie preferences" : "Your privacy matters"}
      </h2>
      {preferences ? (
        <Fragment key="preferences">
          <div className="mt-2 divide-y divide-line">
            <SwitchRow label="Essential" description="Sign-in, security and settings you choose. Always on." checked disabled readOnly />
            <SwitchRow label="Analytics" description={blocked ? GPC_NOTE : "Shows us how Hone is used, so we can improve it."} checked={!blocked && analytics} disabled={blocked} onChange={(e) => setAnalytics(e.currentTarget.checked)} />
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2">
            {blocked ? <Button variant="primary" className="col-span-2" onClick={close}>Close</Button> : (
              <>
                <Button onClick={close}>Cancel</Button>
                <Button variant="primary" onClick={() => save(analytics)}>Save choice</Button>
              </>
            )}
          </div>
        </Fragment>
      ) : (
        <Fragment key="notice">
          <p className="mt-1.5 text-sm text-fg-muted">
            We use essential cookies to keep Hone secure and working. With your permission, we also use analytics to understand how our website is used and improve it.
          </p>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <Button variant="primary" onClick={() => save(true)}>Accept analytics</Button>
            <Button variant="primary" onClick={() => save(false)}>Essential only</Button>
            <Button className="col-span-2" onClick={showPreferences}>Manage preferences</Button>
          </div>
        </Fragment>
      )}
      <Link href="/privacy" className="mt-2 inline-flex min-h-11 items-center text-sm underline underline-offset-4 pointer-fine:min-h-8">Privacy Policy</Link>
    </section>
  );
}
