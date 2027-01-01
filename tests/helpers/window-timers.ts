import { afterEach, beforeEach, vi, type MockInstance } from "vitest";

/**
 * A component may start a real timer that outlasts the test, such as the one that takes a "Saved" mark away. If it fires after the
 * window is gone, a run with every test passed turns red. Call this below the file's own hooks: its clean-up then runs before theirs.
 */
export function clearWindowTimersAfterEach(): void {
  let timers: MockInstance<typeof window.setTimeout>;
  beforeEach(() => {
    timers = vi.spyOn(window, "setTimeout");
  });
  afterEach(() => {
    for (const { value } of timers.mock.results) window.clearTimeout(value);
    timers.mockRestore();
  });
}
