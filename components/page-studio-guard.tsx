"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Presence } from "@/components/motion/presence";
import { PAGE_STUDIO_CHANNEL, PAGE_STUDIO_HEADER, PAGE_STUDIO_PARAM, studioSwitchedMessage } from "@/lib/studio/page-studio";

export type PageStudioStatus = { switched: boolean; studioName: string | null };

type Props = {
  studioId: string;
  studioName: string | null;
  checkOnReturn?: boolean;
  checkAction: (pageStudioId: string) => Promise<PageStudioStatus>;
  switchBackAction: (formData: FormData) => void | Promise<void>;
};

const RECHECK_EVENT = "hone:page-studio-recheck";
let stamp: string | null = null;
let installed = false;

function hasActionHeader(init: RequestInit | undefined): boolean {
  if (!init?.headers) return false;
  return new Headers(init.headers).has("Next-Action");
}

// Constraint: Next 15 sends each server action as a global fetch with a Next-Action header (pinned by a guard).
function installActionStamp(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  const original = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    if (stamp === null || !hasActionHeader(init)) return original(input, init);
    const headers = new Headers(init?.headers);
    headers.set(PAGE_STUDIO_HEADER, stamp);
    const response = await original(input, { ...init, headers });
    if (response.status >= 500) window.dispatchEvent(new Event(RECHECK_EVENT));
    return response;
  };
}

export function PageStudioGuard({ studioId, studioName, checkOnReturn = true, checkAction, switchBackAction }: Props) {
  const [switchedTo, setSwitchedTo] = useState<{ name: string | null } | null>(null);

  const lastCheck = useRef(0);
  const channelRef = useRef<BroadcastChannel | null>(null);
  const recheck = useCallback(async (force: boolean) => {
    const now = Date.now();
    if (!force && now - lastCheck.current < 5000) return;
    lastCheck.current = now;
    try {
      const status = await checkAction(studioId);
      setSwitchedTo(status.switched ? { name: status.studioName } : null);
    } catch {
      return;
    }
  }, [checkAction, studioId]);

  useEffect(() => {
    stamp = studioId;
    installActionStamp();
    const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(PAGE_STUDIO_CHANNEL);
    channelRef.current = channel;
    channel?.postMessage({ studioId, studioName });
    if (channel) {
      channel.onmessage = (event: MessageEvent) => {
        const data = event.data as { studioId?: unknown; studioName?: unknown } | null;
        if (!data || typeof data.studioId !== "string") return;
        setSwitchedTo(data.studioId === studioId ? null : { name: typeof data.studioName === "string" ? data.studioName : null });
      };
    }
    const onVisible = () => {
      if (checkOnReturn && document.visibilityState === "visible") void recheck(false);
    };
    const onRecheck = () => void recheck(true);
    // Security: a download is a plain navigation, so export links carry the page studio as a parameter.
    const onClick = (event: MouseEvent) => {
      const anchor = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor) return;
      const url = new URL(anchor.href, window.location.href);
      if (url.origin !== window.location.origin || !url.pathname.endsWith("/export.csv")) return;
      url.searchParams.set(PAGE_STUDIO_PARAM, studioId);
      anchor.href = url.toString();
    };
    document.addEventListener("visibilitychange", onVisible);
    document.addEventListener("click", onClick, true);
    window.addEventListener(RECHECK_EVENT, onRecheck);
    return () => {
      if (stamp === studioId) stamp = null;
      channel?.close();
      if (channelRef.current === channel) channelRef.current = null;
      document.removeEventListener("visibilitychange", onVisible);
      document.removeEventListener("click", onClick, true);
      window.removeEventListener(RECHECK_EVENT, onRecheck);
    };
  }, [studioId, studioName, checkOnReturn, recheck]);

  const other = switchedTo?.name ?? null;
  return (
    <Presence open={switchedTo !== null}>
      <div className="fixed inset-0 z-[100] flex items-center justify-center bg-neutral-950/60 p-4" data-testid="page-studio-switched" data-motion="backdrop">
        <div
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="page-studio-switched-title"
          data-motion="panel"
          className="w-full max-w-md rounded-lg bg-white p-6 text-neutral-900 shadow-xl dark:bg-neutral-900 dark:text-neutral-100"
        >
          <p id="page-studio-switched-title" className="text-base font-semibold">
            {studioSwitchedMessage(other)}.
          </p>
          <div className="mt-5 flex flex-wrap gap-3">
            <button
              type="button"
              autoFocus
              onClick={() => window.location.reload()}
              className="inline-flex min-h-11 items-center rounded-md bg-neutral-900 px-4 text-sm font-medium text-white dark:bg-white dark:text-neutral-900"
            >
              Reload in {other ?? "the other studio"}
            </button>
            <form
              action={switchBackAction}
              onSubmit={() => {
                setSwitchedTo(null);
                channelRef.current?.postMessage({ studioId, studioName });
              }}
            >
              <input type="hidden" name="studio_id" value={studioId} />
              <button
                type="submit"
                className="inline-flex min-h-11 items-center rounded-md border border-neutral-300 px-4 text-sm font-medium dark:border-neutral-700"
              >
                Switch back to {studioName ?? "this studio"}
              </button>
            </form>
          </div>
        </div>
      </div>
    </Presence>
  );
}
