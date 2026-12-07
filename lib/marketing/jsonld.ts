import { CANONICAL_HOST, CONTACT_EMAIL, CURRENCY, MARKETING_PAGES, PRICING_PLANS } from "./content";
import type { ResourceArticle } from "./resources";

const abs = (path: string): string =>
  path === "/" ? CANONICAL_HOST : `${CANONICAL_HOST}${path}`;

export function priceValue(label: string): number {
  return Number(/\d+(?:\.\d+)?/.exec(label)?.[0] ?? Number.NaN);
}

export function organizationLd() {
  return {
    "@context": "https://schema.org",
    "@type": "Organization",
    name: "Hone",
    url: CANONICAL_HOST,
    description: "Electrolysis practice software with treatment memory, built for electrologists.",
    email: CONTACT_EMAIL,
    logo: `${CANONICAL_HOST}/icon`,
  };
}

export function webSiteLd() {
  return {
    "@context": "https://schema.org",
    "@type": "WebSite",
    name: "Hone",
    url: CANONICAL_HOST,
  };
}

function homeDescription(): string {
  const home = MARKETING_PAGES.find((p) => p.path === "/");
  if (!home?.description) {
    throw new Error('jsonld: the "/" route has no declared description');
  }
  return home.description;
}

export function softwareApplicationLd() {
  const offers = PRICING_PLANS.filter((p) => p.priceLabel).map((p) => ({
    "@type": "Offer",
    name: p.name,
    price: priceValue(p.priceLabel as string),
    priceCurrency: CURRENCY,
    url: abs("/pricing"),
    category: "SubscriptionService",
  }));
  return {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: "Hone",
    applicationCategory: "BusinessApplication",
    operatingSystem: "Web",
    url: CANONICAL_HOST,
    description: homeDescription(),
    offers: {
      "@type": "OfferCatalog",
      name: "Hone plans",
      itemListElement: offers,
    },
  };
}

export function breadcrumbLd(items: { name: string; path: string }[]) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((it, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: it.name,
      item: abs(it.path),
    })),
  };
}

export function articleLd(a: ResourceArticle) {
  return {
    "@context": "https://schema.org",
    "@type": "Article",
    headline: a.title,
    description: a.description,
    datePublished: a.datePublished,
    dateModified: a.dateModified,
    author: { "@type": "Organization", name: a.author, url: abs(a.authorHref) },
    publisher: {
      "@type": "Organization",
      name: "Hone",
      logo: { "@type": "ImageObject", url: `${CANONICAL_HOST}/icon` },
    },
    mainEntityOfPage: abs(a.slug),
  };
}

export function faqPageLd(faq: { q: string; a: string }[]) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: faq.map((f) => ({
      "@type": "Question",
      name: f.q,
      acceptedAnswer: { "@type": "Answer", text: f.a },
    })),
  };
}
