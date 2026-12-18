export type ResourceArticle = {
  slug: string;
  title: string;
  description: string;
  author: string;
  authorHref: string;
  datePublished: string;
  dateModified: string;
  readingTime: string;
};

export const RESOURCE_AUTHOR = "The Hone team" as const;
export const RESOURCE_AUTHOR_HREF = "/electrolysis-software" as const;

export const RESOURCE_ARTICLES: ReadonlyArray<ResourceArticle> = [
  {
    slug: "/resources/electrolysis-treatment-record-checklist",
    title: "What to record in an electrolysis treatment record",
    description:
      "A practical checklist of what to capture in an electrolysis treatment record, from client details and machine settings to probe lot and aftercare.",
    author: RESOURCE_AUTHOR,
    authorHref: RESOURCE_AUTHOR_HREF,
    datePublished: "2026-07-18",
    dateModified: "2026-07-18",
    readingTime: "6 min read",
  },
  {
    slug: "/resources/moving-an-electrolysis-practice-from-paper-records",
    title: "Moving an electrolysis practice from paper records",
    description:
      "How to move an electrolysis practice from paper treatment cards to structured digital records without losing client history.",
    author: RESOURCE_AUTHOR,
    authorHref: RESOURCE_AUTHOR_HREF,
    datePublished: "2026-07-18",
    dateModified: "2026-07-18",
    readingTime: "7 min read",
  },
] as const;

export function getResourceArticle(slug: string): ResourceArticle | undefined {
  return RESOURCE_ARTICLES.find((a) => a.slug === slug);
}

export const RESOURCE_DISCLAIMER =
  "This guide is operational information from the team building Hone, not medical or legal advice. Record-keeping and public-health requirements vary by jurisdiction, so always confirm what applies to your practice with your local regulatory or public-health authority." as const;
