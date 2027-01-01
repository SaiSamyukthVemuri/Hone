// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://app.hone.example.com/"}
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearLegacyPostHogStorage } from "@/lib/analytics/legacy-posthog-storage";

const COOKIE = "ph_phc_synthetic_posthog";

function cookieNames(): string[] {
  return document.cookie.split(";").map((c) => c.split("=")[0].trim()).filter(Boolean);
}

function seed() {
  document.cookie = `${COOKIE}=x; path=/; domain=.example.com`;
  document.cookie = "sb-synthetic-auth-token=keep; path=/";
  localStorage.setItem(COOKIE, "x");
  sessionStorage.setItem("ph_phc_synthetic_window_id", "x");
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const name of cookieNames()) {
    document.cookie = `${name}=; Max-Age=0; path=/`;
    document.cookie = `${name}=; Max-Age=0; path=/; domain=.example.com`;
  }
  localStorage.clear();
  sessionStorage.clear();
});

describe("clearLegacyPostHogStorage when the browser refuses access", () => {
  it("still clears cookies and sessionStorage when localStorage throws", () => {
    seed();
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
      throw new DOMException("denied", "SecurityError");
    });

    expect(() => clearLegacyPostHogStorage()).not.toThrow();
    expect(cookieNames()).toEqual(["sb-synthetic-auth-token"]);
    expect(sessionStorage.length).toBe(0);
  });

  it("still clears web storage when document.cookie throws", () => {
    seed();
    vi.spyOn(document, "cookie", "get").mockImplementation(() => {
      throw new DOMException("denied", "SecurityError");
    });

    expect(() => clearLegacyPostHogStorage()).not.toThrow();
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });
});
