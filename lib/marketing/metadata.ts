import type { Metadata } from "next";
import { MARKETING_PAGES } from "./content";

export function marketingMetadata(path: string): Metadata {
  const page = MARKETING_PAGES.find((p) => p.path === path);
  const isProd = process.env.VERCEL_ENV === "production";

  const indexable = page?.indexable ?? false;
  const robots = isProd
    ? { index: indexable, follow: true }
    : { index: false, follow: false };

  if (!page || !page.title || !page.description) {
    return { alternates: { canonical: path }, robots };
  }

  return {
    title: { absolute: page.title },
    description: page.description,
    alternates: { canonical: path },
    robots,
    openGraph: {
      type: "website",
      url: path,
      siteName: "Hone",
      locale: "en_CA",
      title: page.title,
      description: page.description,
    },
    twitter: {
      card: "summary_large_image",
      title: page.title,
      description: page.description,
    },
  };
}
