import { vi } from "vitest";
// HON-93: suites that drive a send path run as a Canadian studio; the country gate's own suites unmock this.
vi.mock("@/lib/sms/studio-country", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/sms/studio-country")>();
  return { ...real, readStudioSmsCountry: () => Promise.resolve("CA" as const) };
});
