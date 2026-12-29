import { NextRequest, NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { middleware } from "@/middleware";
import { updateSession } from "@/lib/supabase/middleware";
import { publicBookingUrl } from "@/lib/booking/studio-subdomains";
import { RESERVED_STUDIO_SLUGS } from "@/lib/studios/reserved-identity";

vi.mock("@/lib/supabase/middleware", () => ({ updateSession: vi.fn() }));
const origin = "https://hone.care";
const request = (host: string, path = "/", method = "GET") =>
  new NextRequest("https://internal.example" + path, { method, headers: { host } });

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", origin);
  vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("HONE_BOOKING_SUBDOMAINS", "on");
  vi.stubEnv("HONE_BOOKING_SUBDOMAIN_EXCEPTIONS", undefined);
  vi.mocked(updateSession).mockResolvedValue(NextResponse.next());
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

describe("booking entry addresses", () => {
  it.each(["a", "9", "orchid", "studio-2", "a".repeat(63)])("opens the existing booking path for %s", async slug => {
    const url = publicBookingUrl(slug, origin);
    expect(url).toBe("https://" + slug + ".hone.care");
    const response = await middleware(new NextRequest(url));
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(origin + "/book/" + slug);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.has("set-cookie")).toBe(false);
    expect(updateSession).not.toHaveBeenCalled();
  });

  it("uses the addressed studio for HEAD and ignores parameters, cookies and forwarded hosts", async () => {
    const req = request("ORCHID.hone.care:443", "/?studio=rose&next=https://example.org&token=private", "HEAD");
    req.headers.set("x-forwarded-host", "rose.hone.care");
    req.cookies.set("hone_selected_studio", "rose");
    const result = await middleware(req);
    expect(result.headers.get("location")).toBe(origin + "/book/orchid");
    expect(result.headers.get("referrer-policy")).toBe("no-referrer");
    expect(updateSession).not.toHaveBeenCalled();
  });

  it.each(["hone.care", "www.hone.care", "preview.vercel.app", "localhost:3000", "orchid.hone.care.example"])(
    "leaves existing routes on %s with the normal middleware", async host => {
      for (const path of ["/", "/book/orchid?campaign=original", "/book/orchid/visit", "/portal", "/api/stripe/webhook", "/api/twilio/inbound-sms"]) {
        const req = request(host, path);
        req.headers.set("x-forwarded-host", "orchid.hone.care");
        expect((await middleware(req)).headers.get("x-middleware-next")).toBe("1");
        expect(updateSession).toHaveBeenLastCalledWith(req);
      }
    },
  );

  it.each([["POST", "/"], ["PUT", "/"], ["GET", "/admin"], ["GET", "/portal"], ["GET", "/book/rose"], ["GET", "/settings/waitlist"], ["POST", "/api/stripe/webhook"]])(
    "refuses %s %s on booking hosts", async (method, path) => {
      const res = await middleware(request("orchid.hone.care", path, method));
      expect(res.status).toBe(404);
      expect(res.headers.has("location")).toBe(false);
      expect(updateSession).not.toHaveBeenCalled();
    },
  );

  it("never routes reserved, invalid or overlong labels as public studios", async () => {
    for (const slug of [...RESERVED_STUDIO_SLUGS.filter(s => s !== "www"), "hone-staff", "kappa", "a.b", "-name", "end-", "a_b", "xn--foo", "a".repeat(64)]) {
      expect(publicBookingUrl(slug, origin)).toBe(origin + "/book/" + slug);
      expect((await middleware(request(slug + ".hone.care"))).status, slug).toBe(404);
    }
    expect(updateSession).not.toHaveBeenCalled();
  });

  it.each([undefined, "off", "true", "ON"])("defaults to path links with mode %s", async mode => {
    vi.stubEnv("HONE_BOOKING_SUBDOMAINS", mode);
    expect(publicBookingUrl("orchid", origin)).toBe(origin + "/book/orchid");
    expect((await middleware(request("orchid.hone.care"))).status).toBe(404);
  });

  it("can verify DNS and keep previously issued aliases working before or after advertising them", async () => {
    vi.stubEnv("HONE_BOOKING_SUBDOMAINS", "verify");
    expect(publicBookingUrl("orchid", origin)).toBe(origin + "/book/orchid");
    expect((await middleware(request("orchid.hone.care"))).headers.get("location")).toBe(origin + "/book/orchid");
  });

  it("keeps preview and local origins isolated from production", async () => {
    const preview = "https://preview.example";
    expect(publicBookingUrl("orchid", preview + "/")).toBe(preview + "/book/orchid");
    vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", preview);
    expect((await middleware(request("orchid.hone.care"))).status).toBe(404);
    vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", origin);
    vi.stubEnv("VERCEL_ENV", "preview");
    expect(publicBookingUrl("orchid", origin)).toBe(origin + "/book/orchid");
    expect((await middleware(request("orchid.hone.care"))).status).toBe(404);
  });
});

describe("exceptional studio addresses", () => {
  const long = "a".repeat(64);
  it("round trips a full-length and a grandfathered slug without truncation or taking over a reserved host", async () => {
    vi.stubEnv("HONE_BOOKING_SUBDOMAIN_EXCEPTIONS", "hone-studio-orchid=" + long + ",hone-studio-rose=mail");
    for (const [label, slug] of [["hone-studio-orchid", long], ["hone-studio-rose", "mail"]]) {
      const url = publicBookingUrl(slug, origin);
      expect(url).toBe("https://" + label + ".hone.care");
      expect((await middleware(new NextRequest(url))).headers.get("location")).toBe(origin + "/book/" + slug);
    }
    expect((await middleware(request("mail.hone.care"))).status).toBe(404);
    expect(publicBookingUrl("a".repeat(63), origin)).toBe("https://" + "a".repeat(63) + ".hone.care");
  });

  it.each(["orchid=mail", "hone-studio-one=orchid", "hone-studio-one=mail,hone-studio-two=mail",
    "hone-studio-one=mail,hone-studio-one=api", "hone-studio-one=../portal", "hone-studio-one=mail=api"])(
    "ignores ambiguous or invalid overrides %s", async config => {
      vi.stubEnv("HONE_BOOKING_SUBDOMAIN_EXCEPTIONS", config);
      expect(publicBookingUrl("orchid", origin)).toBe("https://orchid.hone.care");
      expect(publicBookingUrl("mail", origin)).toBe(origin + "/book/mail");
      expect((await middleware(request("hone-studio-one.hone.care"))).status).toBe(404);
    },
  );
});
