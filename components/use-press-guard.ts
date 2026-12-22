"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";

// Constraint: longer than a double click (500 ms) and a finger already on its way to the old words.
const NEW_WORDS_MS = 700;

export type PressGuard = ReturnType<typeof usePressGuard>;

// Constraint: a press counts only for words the person caused, or that were on screen before it began.
export function usePressGuard(words: string, waiting: boolean) {
  const [turn, setTurn] = useState(0);
  const [seen, setSeen] = useState<{ words: string | null; turn: number; announced: boolean }>({ words, turn, announced: false });
  const beganOn = useRef<string | null>(null);
  if (seen.turn !== turn) setSeen({ words, turn, announced: false });
  const ready = !waiting && seen.words === words;

  useEffect(() => {
    if (waiting || ready) return;
    const timer = window.setTimeout(() => setSeen(s => ({ ...s, words, announced: true })), NEW_WORDS_MS);
    return () => window.clearTimeout(timer);
  }, [waiting, ready, words, seen]);

  const begin = () => { beganOn.current = ready ? words : ""; };
  return {
    changedByPerson() {
      beganOn.current = null;
      setTurn(t => t + 1);
    },
    accepts() {
      const from = beganOn.current;
      beganOn.current = null;
      if (ready && (from === null || from === words)) return true;
      setSeen(s => ({ ...s, words: null }));
      return false;
    },
    announcement: ready && seen.announced ? `Ready: ${words}` : "",
    buttonProps: {
      "aria-disabled": !ready,
      onPointerDown: begin,
      onKeyDown(event: KeyboardEvent) {
        if (event.key !== "Enter" && event.key !== " ") return;
        if (event.repeat) event.preventDefault();
        else begin();
      },
    },
  };
}
