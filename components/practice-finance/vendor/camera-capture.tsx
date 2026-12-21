"use client";
/**
 * @license MIT
 * Adapted from Freshbos (https://github.com/wesbos/freshbos) at commit 80e65030bbfa26f36030f5687bbed747009303db,
 * file src/client/components/camera-capture.tsx. MIT License, Copyright (c) 2026 Freshbos contributors.
 * See lib/vendor/freshbos/LICENSE. Changes from upstream: lucide-react icon replaced with an inline SVG,
 * Freshbos "btn" classes replaced with Hone's buttonClasses, isTouchDevice inlined from src/client/lib/pwa.ts
 * (verbatim), and an aria label added.
 */
import { useEffect, useState } from "react";

import { buttonClasses } from "@/components/ui/button";

function isTouchDevice(): boolean {
  if (typeof window === "undefined") return false;
  return window.matchMedia?.("(pointer: coarse)").matches === true || navigator.maxTouchPoints > 0;
}

export function CameraCaptureButton({
  onFile,
  disabled,
  label = "Take a photo",
}: {
  onFile: (file: File) => void;
  disabled?: boolean;
  label?: string;
}) {
  const [touch, setTouch] = useState(false);
  useEffect(() => setTouch(isTouchDevice()), []);
  if (!touch) return null;
  return (
    <label className={buttonClasses({ variant: "primary", className: disabled ? "pointer-events-none opacity-50" : "cursor-pointer" })}>
      <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z" />
        <circle cx="12" cy="13" r="3" />
      </svg>
      <span className="ml-2">{label}</span>
      <input
        type="file"
        accept="image/*"
        capture="environment"
        disabled={disabled}
        aria-label={label}
        style={{ display: "none" }}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) onFile(file);
        }}
      />
    </label>
  );
}
