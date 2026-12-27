"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";

// Constraint: longer than a double click (500 ms) and a finger already on its way to the old words.
const NEW_WORDS_MS = 700;
const REFUSED_PRESS = "Nothing was done yet. Check the amount and press again.";

export type PressGuard = ReturnType<typeof usePressGuard>;

// Constraint: a press that records, charges or refunds counts only on words at rest before it began.
export function usePressGuard(words: string, waiting: boolean, startsReady = false) {
  const [turn, setTurn] = useState(0);
  const [seen, setSeen] = useState<{ words: string | null; turn: number; announced: boolean }>({ words: startsReady ? words : null, turn, announced: false });
  const beganOn = useRef<string | null>(null);
  const [refused, setRefused] = useState(false);
  if (seen.turn !== turn) setSeen({ words, turn, announced: false });
  else if (waiting && seen.words !== null) setSeen({ ...seen, words: null });
  const ready = !waiting && seen.words === words;

  useEffect(() => {
    if (waiting || ready) return;
    let timer = 0;
    // Constraint: words that change in a hidden tab have not been seen, so the rest starts when the tab is shown.
    const rest = () => {
      window.clearTimeout(timer);
      if (document.visibilityState !== "hidden") timer = window.setTimeout(() => setSeen(s => ({ ...s, words, announced: true })), NEW_WORDS_MS);
    };
    rest();
    document.addEventListener("visibilitychange", rest);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", rest);
    };
  }, [waiting, ready, words, seen]);

  const begin = () => { beganOn.current = ready ? words : ""; };
  const restAgain = () => setSeen(s => ({ ...s, words: null }));
  return {
    // Constraint: a choice made while the button rests may be a stray tap, so it does not end the rest.
    changedByPerson() {
      beganOn.current = null;
      setRefused(false);
      if (ready) setTurn(t => t + 1);
      else restAgain();
    },
    accepts() {
      const from = beganOn.current;
      beganOn.current = null;
      const accepted = ready && (from === null || from === words);
      setRefused(!accepted && !waiting);
      if (accepted) return true;
      restAgain();
      return false;
    },
    announcement: ready && seen.announced ? `Ready: ${words}` : "",
    refusal: refused ? REFUSED_PRESS : "",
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
