export type NavItem = { href: string; label: string };

export const MARKETING_NAV: ReadonlyArray<NavItem> = [
  { href: "/#product", label: "Product" },
  { href: "/#records", label: "Records" },
  { href: "/pricing", label: "Pricing" },
  { href: "/login", label: "Sign in" },
];

export const MARKETING_CTA: NavItem = {
  href: "/demo",
  label: "Book walkthrough",
};

export const MARKETING_PALETTE = {
  bg: "#FAFAF7",
  ink: "#0A0A0A",
  muted: "#6B6B6B",
  rule: "#E5E2DA",
  card: "#FFFFFF",
  blueBg: "#EEF3FB",
  blueRule: "#D6E2F2",
  blueInk: "#28456B",
  amberBg: "#FBF3E2",
  amberRule: "#EFE0BE",
  amberInk: "#7A5A18",
  greenBg: "#E4EFE3",
  greenRule: "#CFE3CE",
  greenInk: "#2B5A2B",
  chip: "#F4F2EC",
  band: "#F3F1E9",
  chrome: "#F0EEE6",
} as const;
