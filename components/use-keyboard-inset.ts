import { useEffect } from "react";

const KEYBOARD_MIN_HEIGHT = 120;
const SAVE_ROW_ROOM = 72;

export function useKeyboardInset() {
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const root = document.documentElement;
    const showFocused = () => {
      const field = document.activeElement;
      if (!(field instanceof HTMLElement) || !field.matches("input, textarea, select")) return;
      const box = field.getBoundingClientRect();
      const message = document.querySelector<HTMLElement>("[data-save-message]")?.offsetHeight ?? 0;
      const covered = box.bottom - (viewport.offsetTop + viewport.height - SAVE_ROW_ROOM - message);
      if (covered > 0) window.scrollBy(0, Math.min(covered, Math.max(0, box.top - viewport.offsetTop - SAVE_ROW_ROOM)));
    };
    const onFocus = () => {
      if (root.hasAttribute("data-keyboard-open")) requestAnimationFrame(showFocused);
    };
    const update = () => {
      const inset = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
      const open = viewport.scale < 1.05 && inset > KEYBOARD_MIN_HEIGHT;
      const opened = open && !root.hasAttribute("data-keyboard-open");
      root.toggleAttribute("data-keyboard-open", open);
      root.style.setProperty("--keyboard-inset", open ? `${Math.round(inset)}px` : "0px");
      if (opened) showFocused();
    };
    update();
    document.addEventListener("focusin", onFocus);
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
      document.removeEventListener("focusin", onFocus);
      root.removeAttribute("data-keyboard-open");
      root.style.removeProperty("--keyboard-inset");
    };
  }, []);
}
