"use client";

import { useEffect, useLayoutEffect, useRef } from "react";
import { useMountedByClient } from "@/components/motion/mounted-by-client";

declare global {
  interface Window {
    keptPress?: { take(visit: string): boolean; forget(): void };
  }
}

// Constraint: runs before the app is loaded, and keeps one press in the page's memory only.
export const KEEP_PRESS_SCRIPT =
  "(()=>{let p=null;const on=(n,f)=>addEventListener(n,f,{capture:true,passive:true}),forget=()=>{p=null},top=b=>b.getBoundingClientRect().top;"
  + "window.keptPress={forget,take(v){if(!p||p.visit!==v)return false;const at=p.at;p=null;return performance.now()-at<=5000}};"
  + "on('click',e=>{const b=e.target.closest?.('[data-keep-press]');p=b&&!b.disabled&&!b.working?{visit:b.dataset.keepPress,at:performance.now(),b,top:top(b)}:null});"
  + "on('keydown',forget);on('focusin',e=>{if(p&&e.target!==p.b)forget()});"
  + "on('scroll',()=>{if(p&&Math.abs(top(p.b)-p.top)>24)forget()});"
  + "on('pagehide',forget)})()";

export function KeepPressScript() {
  const mountedByClient = useMountedByClient();
  return mountedByClient ? null : <script dangerouslySetInnerHTML={{ __html: KEEP_PRESS_SCRIPT }} />;
}

export function useKeptPress(visit: string | null, open: () => void) {
  const button = useRef<HTMLButtonElement & { working?: boolean }>(null);
  const latest = useRef(open);
  useLayoutEffect(() => {
    latest.current = open;
    if (button.current) button.current.working = true;
  });
  useEffect(() => {
    if (!visit) return;
    // Constraint: React can start the button during the press itself. Its own handler runs first and forgets the press.
    const later = window.setTimeout(() => {
      if (window.keptPress?.take(visit)) latest.current();
    });
    return () => window.clearTimeout(later);
  }, [visit]);
  return {
    ref: button,
    "data-keep-press": visit ?? undefined,
    onClick: () => {
      window.keptPress?.forget();
      open();
    },
  };
}
