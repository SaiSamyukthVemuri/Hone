/**
 * @license MIT
 * Vendored from Freshbos (https://github.com/wesbos/freshbos) at commit 80e65030bbfa26f36030f5687bbed747009303db,
 * file src/client/components/decimal-input.tsx. MIT License, Copyright (c) 2026 Freshbos contributors.
 * See lib/vendor/freshbos/LICENSE. Changes from upstream: none (verbatim).
 */
/* eslint-disable hone-comments/no-comments -- upstream source kept verbatim; see lib/vendor/freshbos/UPSTREAM.md */
/**
 * A text field for a decimal number: a rate, quantity, amount or percent (#269).
 *
 * `<input type="number">` reports an empty value while the text is partial ("-", "1e"), so a form
 * that parses on every change resets the field to 0 and the next keys are appended to that ("030",
 * "0100"). It also takes scientific notation ("2e10") and changes on the scroll wheel and arrow keys.
 * This field keeps what the person typed as its own text, accepts only digits, one decimal
 * separator (`.` or `,`) and, where negatives are allowed, one leading `-`, and caps the digits
 * at what the server stores: 999,999,999.99 for amounts, 4 decimals for a unit price
 * (src/shared/money.ts). It is `inputmode="decimal"`, so phones still show the number keypad.
 */
import { useEffect, useState } from "react";
import type { InputHTMLAttributes } from "react";

export type DecimalRules = {
  /** Allow one leading "-" (a negative line, a write-off). */
  allowNegative?: boolean;
  /** Digits after the separator (2 for money, 4 for a unit price, 0 for whole numbers). */
  maxDecimals?: number;
  /** Digits before it (9 for money: 999,999,999.99). */
  maxIntegerDigits?: number;
};

function pattern({ allowNegative = false, maxDecimals = 2, maxIntegerDigits = 9 }: DecimalRules) {
  const sign = allowNegative ? "-?" : "";
  const fraction = maxDecimals > 0 ? `([.,]\\d{0,${maxDecimals}})?` : "";
  return new RegExp(`^${sign}\\d{0,${maxIntegerDigits}}${fraction}$`);
}

/**
 * Pasted text as a plain number: no spaces or currency symbols, and thousands separators dropped
 * ("$1,234.50" → "1234.50", "1.234,50" → "1234,50"). Null when it has anything else (letters, "e").
 */
function cleanPasted(raw: string, maxDecimals: number): string | null {
  const text = raw.replaceAll(/[\s\p{Sc}]/gu, "");
  if (/[^\d.,-]/.test(text)) return null;
  const negative = text.startsWith("-");
  const body = negative ? text.slice(1) : text;
  if (body.includes("-")) return null;
  const last = Math.max(body.lastIndexOf("."), body.lastIndexOf(","));
  if (last < 0) return text;
  const sep = body[last]!;
  const after = body.slice(last + 1);
  // One separator with no more decimals than allowed is the decimal point; otherwise they group thousands.
  const decimal =
    body.split(sep).length === 2 &&
    after.length <= maxDecimals &&
    (sep === "." || !body.includes(".") || body.lastIndexOf(".") < last);
  const digits = (s: string) => s.replaceAll(/[.,]/g, "");
  const out = decimal ? `${digits(body.slice(0, last))}.${after}` : digits(body);
  return (negative ? "-" : "") + out;
}

/**
 * What the field shows after a change: `next` when it is (or can become) a number under the rules,
 * pasted text cleaned up when that makes it one, else `prev` (the keystroke or paste is ignored).
 */
export function acceptDecimalText(next: string, prev: string, rules: DecimalRules = {}): string {
  const re = pattern(rules);
  if (re.test(next)) return next;
  // Only pasted (or dropped) text is cleaned up: a typed key that doesn't fit is ignored.
  if (next.length - prev.length < 2) return prev;
  const cleaned = cleanPasted(next, rules.maxDecimals ?? 2);
  return cleaned !== null && re.test(cleaned) ? cleaned : prev;
}

/** The number in the field's text: "" and a lone "-" or separator are 0; "12,5" is 12.5. */
export function parseDecimalText(text: string): number {
  const n = Number(text.replace(",", "."));
  return Number.isFinite(n) ? n : 0;
}

/** The text tidied when the field loses focus: "030" → "30", "12," → "12", "-" → "", ",5" → "0.5". */
export function tidyDecimalText(text: string): string {
  const m = /^(-?)(\d*)(?:[.,](\d*))?$/.exec(text);
  if (!m) return text;
  const [, sign, int = "", frac = ""] = m;
  if (!int && !frac) return "";
  const whole = int.replace(/^0+(?=\d)/, "") || "0";
  const out = frac ? `${whole}.${frac}` : whole;
  return /^0(\.0*)?$/.test(out) ? out : sign + out;
}

/** How a stored value is first shown: a number as plain decimals (never "1e-7"), a string as is. */
export function decimalTextOf(
  value: number | string | null | undefined,
  maxDecimals = 2,
  blankZero = false,
): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (!Number.isFinite(value) || (blankZero && value === 0)) return "";
  const s = String(value);
  return s.includes("e") ? String(Number(value.toFixed(maxDecimals))) : s;
}

type InputProps = Omit<
  InputHTMLAttributes<HTMLInputElement>,
  "value" | "onChange" | "type" | "inputMode" | "defaultValue"
>;

export type DecimalInputProps = InputProps &
  DecimalRules & {
    /** The current value: a number, or the text a form keeps as a string. */
    value: number | string | null | undefined;
    /** The new value, as a number and as normalized text ("12,5" → "12.5"). */
    onValueChange: (value: number, text: string) => void;
    /** Show an empty field for 0 (with a placeholder) instead of "0". */
    blankZero?: boolean;
  };

export function DecimalInput({
  value,
  onValueChange,
  allowNegative,
  maxDecimals = 2,
  maxIntegerDigits,
  blankZero,
  onBlur,
  ...rest
}: DecimalInputProps) {
  const rules = { allowNegative, maxDecimals, maxIntegerDigits };
  const [text, setText] = useState(() => decimalTextOf(value, maxDecimals, blankZero));
  // A new value from outside (an item picked, a mode switched) replaces the text; the value this
  // field just reported (the same number) doesn't, so "-", "0." and "030" stay as typed.
  useEffect(() => {
    const outside = typeof value === "string" ? parseDecimalText(value) : (value ?? 0);
    setText((current) =>
      parseDecimalText(current) === outside
        ? current
        : decimalTextOf(value, maxDecimals, blankZero),
    );
  }, [value, maxDecimals, blankZero]);
  return (
    <input
      {...rest}
      type="text"
      inputMode="decimal"
      autoComplete="off"
      value={text}
      onChange={(e) => {
        const next = acceptDecimalText(e.target.value, text, rules);
        if (next === text) return;
        setText(next);
        onValueChange(parseDecimalText(next), next.replace(",", "."));
      }}
      onBlur={(e) => {
        const tidy = tidyDecimalText(text);
        if (tidy !== text) {
          setText(tidy);
          onValueChange(parseDecimalText(tidy), tidy);
        }
        onBlur?.(e);
      }}
    />
  );
}
