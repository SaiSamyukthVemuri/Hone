import type { MetadataRoute } from "next";
import { CANONICAL_HOST, MARKETING_PAGES } from "@/lib/marketing/content";
import { RESOURCE_ARTICLES } from "@/lib/marketing/resources";

export default function sitemap(): MetadataRoute.Sitemap {
  const modified = new Map(RESOURCE_ARTICLES.map((a) => [a.slug, a.dateModified]));

  return MARKETING_PAGES.filter((p) => p.indexable).map((p) => {
    const url = p.path === "/" ? CANONICAL_HOST : `${CANONICAL_HOST}${p.path}`;
    const lastModified = modified.get(p.path);
    return lastModified ? { url, lastModified } : { url };
  });
}
