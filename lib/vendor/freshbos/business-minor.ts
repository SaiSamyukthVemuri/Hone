/**
 * @license MIT
 * Vendored from Freshbos (https://github.com/wesbos/freshbos) at commit 80e65030bbfa26f36030f5687bbed747009303db,
 * file src/shared/business.ts. MIT License, Copyright (c) 2026 Freshbos contributors.
 * See lib/vendor/freshbos/LICENSE. Changes from upstream: excerpt: toMinor and fromMinor only (lines 112-122), verbatim.
 */
/* eslint-disable hone-comments/no-comments -- upstream source kept verbatim; see lib/vendor/freshbos/UPSTREAM.md */
/** Convert a decimal amount to integer minor units (cents) safely. */
export function toMinor(amount: number | string | null | undefined, decimals = 2): number {
  const n = typeof amount === "string" ? Number(amount) : (amount ?? 0);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 10 ** decimals);
}

/** Convert integer minor units back to a decimal number. */
export function fromMinor(minor: number, decimals = 2): number {
  return minor / 10 ** decimals;
}
