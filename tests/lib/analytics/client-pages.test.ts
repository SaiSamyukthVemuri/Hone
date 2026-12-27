import { describe, expect, it } from "vitest";
import { isClientPage } from "@/lib/analytics/client-pages";

describe("pages a studio's clients use", () => {
  it.each(["/book/glow", "/portal", "/portal/login", "/manage/abc", "/cancel/abc", "/reschedule/abc", "/intake/abc"])("%s is one", (p) => expect(isClientPage(p)).toBe(true));
  it.each(["/", "/pricing", "/dashboard", "/bookings", "/calendar"])("%s is not", (p) => expect(isClientPage(p)).toBe(false));
});
