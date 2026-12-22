import type { MetadataRoute } from "next";
import { CANONICAL_HOST } from "@/lib/marketing/content";

export default function robots(): MetadataRoute.Robots {
  const isProd = process.env.VERCEL_ENV === "production";

  if (!isProd) {
    return { rules: [{ userAgent: "*", disallow: "/" }] };
  }

  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        disallow: [
          "/api/",
          "/admin/",
          "/portal",
          "/settings/",
          "/dashboard",
          "/clients",
          "/calendar",
          "/calendar-feed/",
          "/records",
          "/intake/",
          "/cancel/",
          "/reschedule/",
          "/manage/",
          "/getting-started",
          "/notifications",
          "/message-preview",
          "/login",
          "/no-access",
          "/accept-invitation",
          "/auth/",
        ],
      },
    ],
    sitemap: `${CANONICAL_HOST}/sitemap.xml`,
    host: CANONICAL_HOST,
  };
}
