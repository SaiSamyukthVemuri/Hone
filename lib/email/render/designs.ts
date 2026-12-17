import { AA_TEXT, contrastRatio, isHexColor, readableOn } from "./contrast";
import type { BrandingOverrides, ButtonShape, DesignKey, FontStack, HeaderStyle, FooterStyle, HeroStyle, HexColor, RichText } from "./types";

export type DesignPreset = {
  designKey: DesignKey;
  label: string;
  description: string;
  primaryColor: HexColor;
  fontStack: FontStack;
  buttonShape: ButtonShape;
  heroStyle: HeroStyle;
  headerStyle: HeaderStyle;
  footerStyle: FooterStyle;
};

export const DESIGNS: Readonly<Record<DesignKey, DesignPreset>> = {
  hone_default: {
    designKey: "hone_default",
    label: "Hone Default",
    description: "A calm colour band with clear, modern type.",
    primaryColor: "#245447",
    fontStack: "sans",
    buttonShape: "rounded",
    heroStyle: "band",
    headerStyle: "centered",
    footerStyle: "simple",
  },
  minimal: {
    designKey: "minimal",
    label: "Minimal",
    description: "White space, plain type, square buttons.",
    primaryColor: "#242528",
    fontStack: "sans",
    buttonShape: "square",
    heroStyle: "simple",
    headerStyle: "centered",
    footerStyle: "simple",
  },
  classic: {
    designKey: "classic",
    label: "Classic",
    description: "Serif headings and a letterhead feel.",
    primaryColor: "#202E46",
    fontStack: "serif",
    buttonShape: "square",
    heroStyle: "band",
    headerStyle: "centered",
    footerStyle: "detailed",
  },
  soft_colour: {
    designKey: "soft_colour",
    label: "Soft Colour",
    description: "A soft tint of your colour with rounded buttons.",
    primaryColor: "#795679",
    fontStack: "serif",
    buttonShape: "pill",
    heroStyle: "soft",
    headerStyle: "centered",
    footerStyle: "simple",
  },
  botanical: {
    designKey: "botanical",
    label: "Botanical",
    description: "Deep green with a quiet leaf illustration.",
    primaryColor: "#194637",
    fontStack: "serif",
    buttonShape: "rounded",
    heroStyle: "leaves",
    headerStyle: "centered",
    footerStyle: "detailed",
  },
};

export const BRAND_SWATCHES: ReadonlyArray<HexColor> = ["#245447", "#202E46", "#795679", "#99522D", "#37618D", "#212121"];

export const FONT_STACKS: Readonly<Record<FontStack, string>> = {
  sans: "'DM Sans', Arial, Helvetica, sans-serif",
  serif: "Lora, Georgia, 'Times New Roman', serif",
};

export const BODY_FONT = FONT_STACKS.sans;

export const BUTTON_RADIUS: Readonly<Record<ButtonShape, string>> = {
  square: "0px",
  rounded: "9px",
  pill: "40px",
};

const INK: HexColor = "#212826";
const TEXT: HexColor = "#35413D";
const MUTED: HexColor = "#5B6D67";
const RULE: HexColor = "#DEE5DF";
const PAGE: HexColor = "#F1F2EE";
const WHITE: HexColor = "#FFFFFF";

export type Theme = {
  designKey: DesignKey;
  displayName: string;
  logoUrl: string | null;
  brand: HexColor;
  onBrand: HexColor;
  ink: HexColor;
  text: HexColor;
  muted: HexColor;
  rule: HexColor;
  page: HexColor;
  card: HexColor;
  headerBackground: HexColor;
  headerText: HexColor;
  tint: HexColor;
  heroBackground: HexColor;
  heroText: HexColor;
  button: HexColor;
  onButton: HexColor;
  headingFont: string;
  radius: string;
  heroStyle: HeroStyle;
  headerStyle: HeaderStyle;
  footerStyle: FooterStyle;
  signature: RichText | null;
  closing: RichText | null;
};

export function mix(a: HexColor, b: HexColor, weightA: number): HexColor {
  const pa = parseInt(a.slice(1), 16);
  const pb = parseInt(b.slice(1), 16);
  const ch = (shift: number) => Math.round(((pa >> shift) & 255) * weightA + ((pb >> shift) & 255) * (1 - weightA));
  return `#${[16, 8, 0].map((s) => ch(s).toString(16).padStart(2, "0")).join("").toUpperCase()}`;
}

function pick<T extends string>(value: unknown, allowed: Readonly<Record<T, unknown>>, fallback: T): T {
  return typeof value === "string" && Object.hasOwn(allowed, value) ? (value as T) : fallback;
}

function readable(fg: HexColor, bg: HexColor, fallback: HexColor): HexColor {
  return contrastRatio(fg, bg) >= AA_TEXT ? fg : fallback;
}

export function resolveTheme(input: { studioName: string; global?: BrandingOverrides | null; override?: BrandingOverrides | null }): Theme {
  const merged: BrandingOverrides = { ...(input.global ?? {}), ...(input.override ?? {}) };
  const preset = DESIGNS[pick(merged.designKey, DESIGNS, "hone_default")];
  const brand = isHexColor(merged.primaryColor) ? merged.primaryColor : preset.primaryColor;
  const page = isHexColor(merged.backgroundColor) ? merged.backgroundColor : PAGE;
  const tint = mix(brand, WHITE, 0.07);
  const heroStyle = pick(merged.heroStyle, { band: 1, leaves: 1, simple: 1, soft: 1 }, preset.heroStyle);
  const heroBackground = heroStyle === "simple" ? WHITE : heroStyle === "soft" ? tint : brand;
  const ink = readable(brand, WHITE, INK);
  const headerBackground = isHexColor(merged.headerColor) ? merged.headerColor : WHITE;
  let button = isHexColor(merged.buttonColor) ? merged.buttonColor : brand;
  if (contrastRatio(readableOn(button), button) < AA_TEXT || contrastRatio(button, WHITE) < 3) button = ink;
  return {
    designKey: preset.designKey,
    displayName: merged.displayName?.trim() || input.studioName,
    logoUrl: merged.logoUrl ?? null,
    brand,
    onBrand: readableOn(brand),
    ink,
    text: TEXT,
    muted: MUTED,
    rule: isHexColor(merged.accentColor) ? merged.accentColor : RULE,
    page,
    card: WHITE,
    headerBackground,
    headerText: readable(ink, headerBackground, readableOn(headerBackground)),
    tint,
    heroBackground,
    heroText: heroStyle === "band" || heroStyle === "leaves" ? readableOn(brand) : ink,
    button,
    onButton: readableOn(button),
    headingFont: FONT_STACKS[pick(merged.fontStack, FONT_STACKS, preset.fontStack)],
    radius: BUTTON_RADIUS[pick(merged.buttonShape, BUTTON_RADIUS, preset.buttonShape)],
    heroStyle,
    headerStyle: pick(merged.headerStyle, { left: 1, centered: 1 }, preset.headerStyle),
    footerStyle: pick(merged.footerStyle, { simple: 1, detailed: 1 }, preset.footerStyle),
    signature: merged.signature ?? null,
    closing: merged.closing ?? null,
  };
}
