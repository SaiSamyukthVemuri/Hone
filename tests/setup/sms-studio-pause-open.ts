import { vi } from "vitest";
vi.mock("@/lib/sms/studio-pause", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/sms/studio-pause")>();
  return { ...real, studioSmsPaused: () => Promise.resolve(false) };
});
