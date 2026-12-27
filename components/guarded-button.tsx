"use client";

import type { ButtonHTMLAttributes } from "react";
import { PressStatus } from "@/components/press-status";
import { usePressGuard } from "@/components/use-press-guard";

type Props = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children" | "type" | "onClick" | "onPointerDown" | "onKeyDown" | "aria-disabled"> & {
  words: string;
  busy?: boolean;
  busyWords?: string;
  onClick: () => void;
};

export function GuardedButton({ words, busy = false, busyWords, onClick, disabled, className = "", ...rest }: Props) {
  const press = usePressGuard(words, busy);
  return (
    <>
      <button type="button" {...rest} {...press.buttonProps} disabled={disabled || busy} onClick={() => { if (press.accepts()) onClick(); }}
        className={`${className} aria-disabled:cursor-not-allowed aria-disabled:opacity-50`}>
        {busy && busyWords ? busyWords : words}
      </button>
      <PressStatus press={press} />
    </>
  );
}
