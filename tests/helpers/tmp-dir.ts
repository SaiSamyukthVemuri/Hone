import { afterAll } from "vitest";
import { makeTmpDir as allocate } from "./owned-tmp-dir";

const cleanups: (() => void)[] = [];
afterAll(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

export function makeTmpDir(prefix: string): string {
  return allocate(prefix, cleanup => cleanups.push(cleanup));
}
