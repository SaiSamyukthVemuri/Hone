import { vi } from "vitest";
// HON-93: send-path suites set VERCEL_ENV=production; the alarm's own suite unmocks this so no other suite reaches a real client.
vi.mock("@/lib/sms/allowlist-alarm", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/sms/allowlist-alarm")>();
  return { ...real, alarmActiveStudioNotAllowlisted: () => Promise.resolve("not_production" as const) };
});
