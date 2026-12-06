import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  POSITIONING,
} from "@/lib/marketing/content";
function read(rel: string): string {
  return readFileSync(join(process.cwd(), rel), "utf8");
}
const PAGE = read("app/page.tsx");
const VISUAL = read("app/_components/marketing/visuals/TreatmentMemoryPanel.tsx");
const FILM_PLAYER = read("app/_components/marketing/ProductFilm.tsx");
const HEADER = read("app/_components/marketing/SiteHeader.tsx");
const FOOTER = read("app/_components/marketing/SiteFooter.tsx");
const MOBILE = read("app/_components/marketing/MobileNav.tsx");
function stripComments(s: string): string {
  return s.replace(/^\s*\/\/.*$/gm, " ").replace(/\/\*[\s\S]*?\*\//g, " ");
}
const SURFACE = [PAGE, VISUAL, FILM_PLAYER, HEADER, FOOTER, MOBILE]
  .map(stripComments)
  .join("\n")
  .replace(/\s+/g, " ");
describe("positioning: category + treatment-memory differentiator", () => {
  it("hero is not the eyebrow==H1 duplication of the old site", () => {
    expect(POSITIONING.heroEyebrow).toBe("Electrolysis practice software");
    expect(POSITIONING.heroH1).toBe(
      "Start the next treatment where the last one ended",
    );
    expect(POSITIONING.heroEyebrow).not.toBe(POSITIONING.heroH1);
  });
});
describe("CTA truthfulness: request, never book", () => {
  it("uses no 'Book … walkthrough' CTA anywhere on the surface", () => {
    expect(SURFACE).not.toMatch(/Book (a|the|your|a 15-minute)[^.]*walkthrough/i);
    expect(SURFACE).not.toMatch(/Book a 15-minute/i);
  });
});
describe("demo-data discipline", () => {
  it("never uses real pilot names, emails, or phone numbers", () => {
    expect(SURFACE).not.toMatch(/chloe|laura|willow/i);
    expect(SURFACE).not.toMatch(/@gmail|@hone\.care/i);
    expect(SURFACE).not.toMatch(/\b\d{3}[-.\s]\d{3}[-.\s]\d{4}\b/);
  });
  it("renders product imagery only from the sanctioned capture directory", () => {
    expect(SURFACE, "use next/image, never a raw <img>").not.toMatch(/<img\b/i);
    const refs = [
      ...SURFACE.matchAll(/from\s+"(@\/app\/_media\/[^"]+|[^"]*\.(?:png|jpe?g|webp|avif|gif|svg))"/g),
    ].map((m) => m[1]);
    for (const ref of refs) {
      expect(ref, `image imported from outside app/_media: ${ref}`).toMatch(
        /^@\/app\/_media\//,
      );
    }
    expect(SURFACE).not.toMatch(/logo wall|as seen (in|on)|customer logos?/i);
    expect(SURFACE).not.toMatch(/unsplash|pexels|shutterstock|getty/i);
  });
});
describe("no forbidden language / overclaims", () => {
  it("drops SaaS / startup filler (prompt §4)", () => {
    for (const banned of [
      /all.in.one/i,
      /AI.powered/i,
      /\bseamless\b/i,
      /next.generation/i,
      /\bempower/i,
      /\bleverage\b/i,
      /\bsupercharge\b/i,
      /revolutionary/i,
      /world.class/i,
      /best.in.class/i,
      /\bunlock\b/i,
      /cutting.edge/i,
    ]) {
      expect(SURFACE).not.toMatch(banned);
    }
  });
  it("makes no autonomous / AI-treatment / diagnosis claim", () => {
    for (const banned of [
      /agentic/i,
      /autonomous/i,
      /self.driving/i,
      /diagnos/i,
      /recommend treatment/i,
      /never forget/i,
      /AI.powered treatment/i,
    ]) {
      expect(SURFACE).not.toMatch(banned);
    }
  });
  it("makes no compliance / medical-grade claim", () => {
    for (const banned of [
      /HIPAA/i,
      /medical.?grade/i,
      /medical advice/i,
      /guaranteed compliance|compliance guaranteed/i,
      /\bSOC ?2\b/i,
      /PIPEDA.certified/i,
    ]) {
      expect(SURFACE).not.toMatch(banned);
    }
  });
  it("makes no live-payment-active or self-service-activation claim", () => {
    expect(SURFACE).not.toMatch(/payments are (live|active)/i);
    expect(SURFACE).not.toMatch(/turn on (live )?payments yourself/i);
  });
  it("never markets Google Calendar (DORMANT)", () => {
    expect(SURFACE).not.toMatch(/google calendar/i);
    expect(SURFACE).not.toMatch(/calendar sync/i);
  });
  it("makes no fake social proof or fabricated counts", () => {
    expect(SURFACE).not.toMatch(/trusted by (thousands|hundreds|millions|\d)/i);
    expect(SURFACE).not.toMatch(/\btestimonial/i);
    expect(SURFACE).not.toMatch(/customers? love/i);
    expect(SURFACE).not.toMatch(/\d+\s?(\+|k)?\s?(studios|users|customers|practitioners) (use|trust|love)/i);
  });
});
