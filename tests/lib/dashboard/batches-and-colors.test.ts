import { expect, it } from "vitest";
import { seriesTone } from "@/components/ui/data-tone";
import { resolveBirthdayColor } from "@/lib/birthday-colors";
import { chunkIds } from "@/lib/dashboard/in-chunks";

it("preserves dashboard IDs in order across two full batches and a single remainder", () => {
  const ids = Array.from({ length: 161 }, (_, i) => String(i));
  const chunks = chunkIds(ids);
  expect(chunks.map(chunk => chunk.length)).toEqual([80, 80, 1]);
  expect(chunks.flat()).toEqual(ids);
});

it("uses the default birthday palette for a retired color and respects a known choice", () => {
  expect(resolveBirthdayColor("retired")).toEqual(resolveBirthdayColor("purple"));
  expect(resolveBirthdayColor("green")).not.toEqual(resolveBirthdayColor("purple"));
});

it("cycles through six distinct chart tones without dropping a series color", () => {
  const tones = Array.from({ length: 12 }, (_, i) => seriesTone(i));
  expect(new Set(tones.slice(0, 6)).size).toBe(6);
  expect(tones.slice(6)).toEqual(tones.slice(0, 6));
  expect(tones).not.toContain(undefined);
});
