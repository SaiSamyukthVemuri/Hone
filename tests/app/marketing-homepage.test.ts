import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  POSITIONING,
  WALKTHROUGH,
  PRICING_PLANS,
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
const LAYOUT = read("app/layout.tsx");
const CSS = read("app/globals.css");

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

  it("the homepage consumes the shared positioning + CTA constants", () => {
    expect(PAGE).toMatch(/POSITIONING\.heroEyebrow/);
    expect(PAGE).toMatch(/POSITIONING\.heroH1/);
    expect(PAGE).toMatch(/POSITIONING\.differentiationLine/);
    expect(PAGE).toMatch(/WALKTHROUGH\.primaryLabel/);
    expect(WALKTHROUGH.primaryLabel).toMatch(/^Request /);
  });

  it("keeps the category phrase in the footer, not repeated in the homepage body", () => {
    expect(PAGE).not.toMatch(/POSITIONING\.keepPhrase/);
    expect(FOOTER).toMatch(/POSITIONING\.keepPhrase/);
    expect(POSITIONING.keepPhrase).toBe("Treatment memory for electrologists");
  });

  it("metadata is wired through the shared per-page helper", () => {
    expect(PAGE).toMatch(/marketingMetadata\("\/"\)/);
    expect(PAGE).toMatch(/export const metadata/);
  });
});

describe("required homepage sections (copy deck v2.2 §3)", () => {
  const BLOCKS: { name: string; anchor: RegExp }[] = [
    { name: "1 film", anchor: /Before the client sits down/ },
    { name: "2 per-area history", anchor: /Every area keeps its own history/ },
    { name: "3 each detail in its own field", anchor: /Each detail in its own field/ },
    { name: "4 connected workflow", anchor: /<WorkflowGrid steps=/ },
    { name: "5 what was used", anchor: /Know what was used, and when/ },
    { name: "6 how records are kept", anchor: /POSITIONING\.recordsHeading/ },
    { name: "7 pricing", anchor: /PRICING_PLANS\.map/ },
    { name: "8 walkthrough CTA", anchor: /POSITIONING\.walkthroughHeading/ },
  ];

  it("renders all eight blocks", () => {
    for (const b of BLOCKS) {
      expect(PAGE, `missing block: ${b.name}`).toMatch(b.anchor);
    }
  });

  it("renders them in the deck's order", () => {
    const positions = BLOCKS.map((b) => ({ name: b.name, at: PAGE.search(b.anchor) }));
    for (const p of positions) expect(p.at, `${p.name} not found`).toBeGreaterThan(-1);
    const order = positions.map((p) => p.at);
    const sorted = [...order].sort((a, b) => a - b);
    expect(
      positions.map((p) => p.name),
      `blocks are out of order: ${positions
        .slice()
        .sort((a, b) => a.at - b.at)
        .map((p) => p.name)
        .join(" → ")}`,
    ).toEqual(
      sorted.map((at) => positions.find((p) => p.at === at)!.name),
    );
  });

  it("the film is the homepage's primary section-1 asset, not an illustration", () => {
    expect(PAGE).toMatch(/<ProductFilm\b/);
    const film = PAGE.search(/<ProductFilm\b/);
    for (const preview of [
      /<TreatmentMemoryPanel\b/,
      /<SessionRecordPreview\b/,
      /<CalendarPreview\b/,
    ]) {
      const at = PAGE.search(preview);
      if (at === -1) continue;
      expect(film, `${preview} renders before the film`).toBeLessThan(at);
    }
  });

  it("the trust strip is gone, and what it said is still said once", () => {
    expect("trustStrip" in POSITIONING).toBe(false);
    expect(PAGE).not.toMatch(/trustStrip/);
    const rendered = stripComments(PAGE);
    for (const claim of [
      /Each studio's records are kept apart/,
      /Imported history stays labelled/,
      /Export your records as CSV, on every plan/,
      /No setup fee, and you can cancel anytime/,
    ]) {
      expect(rendered, `the homepage no longer makes this claim: ${claim}`).toMatch(claim);
    }
  });

  it("keeps the editorial pacing: three tones, and the band used as a spine", () => {
    const tones = [...PAGE.matchAll(/tone="(paper|warm|band)"/g)].map((m) => m[1]);
    expect(new Set(tones)).toEqual(new Set(["paper", "warm", "band"]));
    expect(
      tones.filter((t) => t === "band").length,
      "the dark band is the pacing spine — at least the film, the records band and the close",
    ).toBeGreaterThanOrEqual(3);
  });

  it("has a USD pricing block driven by the shared plans (no $19 pilot)", () => {
    expect(PAGE).toMatch(/PRICING_PLANS/);
    expect(PAGE).toMatch(/href="\/pricing"/);
    expect(PRICING_PLANS.some((p) => p.priceLabel?.startsWith("US$"))).toBe(true);
    expect(SURFACE).not.toMatch(/\$19\b/);
  });

  it("no exit claim exceeds what the export actually carries", () => {
    const rendered = stripComments(PAGE);
    for (const overclaim of [
      /your records leave with you/i,
      /all (of )?your (records|data) (leave|come|go) with you/i,
      /take (all|everything|your full)[^.]{0,40}with you/i,
      /full studio history/i,
      /complete (export|record set)/i,
    ]) {
      expect(rendered, `homepage promises more than the export carries: ${overclaim}`)
        .not.toMatch(overclaim);
    }
    expect(PAGE).toMatch(/does and does not yet include/);
  });

  it("makes no personal support promise", () => {
    const rendered = stripComments(PAGE);
    const scanned = `${rendered}\n${POSITIONING.assuranceLine}`;
    for (const promise of [
      /the person who built hone/i,
      /\bfounder\b[^.]{0,30}\b(answers|handles|replies)/i,
      /\b24\s*\/\s*7\b/i,
      /round.the.clock/i,
      /(hone|our) team (answers|handles|replies|is here)/i,
      /dedicated (support|account) (manager|rep)/i,
    ]) {
      expect(scanned, `homepage makes an unsupported support promise: ${promise}`)
        .not.toMatch(promise);
    }
  });

  it("describes the real multi-area model, not one treatment per area", () => {
    const rendered = stripComments(PAGE);
    for (const wrong of [
      /recorded as (four|three|two|separate) treatments/i,
      /each area is (its own|a separate) (treatment|session|record)/i,
      /one treatment per area/i,
      /(a )?\d+-area appointment is recorded as \d+/i,
    ]) {
      expect(rendered, `homepage decomposes a multi-area session wrongly: ${wrong}`)
        .not.toMatch(wrong);
    }
    expect(rendered).toMatch(/findable in its own history/i);
    expect(rendered).toMatch(/one settings block/i);
  });

  it("keeps the append-only claim narrow to what is actually append-only", () => {
    const rendered = stripComments(PAGE);
    for (const overbroad of [
      /\bedits kept as history\b/i,
      /(nothing|no record|no edit) is (ever )?(written over|overwritten)/i,
      /(treatment|session)s? (records? )?(are|is) (never|not) (edited|overwritten|changed)/i,
      /tamper.proof|immutable (record|chart)|locked (chart|record)/i,
    ]) {
      expect(rendered, `homepage over-promises append-only behaviour: ${overbroad}`)
        .not.toMatch(overbroad);
    }
    expect(rendered).toMatch(/a corrected clinical note is saved as a new revision, and the original stays readable/i);
  });

  it("makes no contract or minimum-term claim", () => {
    const rendered = stripComments(PAGE);
    for (const claim of [/no contract/i, /minimum term/i, /\block.?in\b/i]) {
      expect(rendered, `homepage makes an unsupported commercial claim: ${claim}`)
        .not.toMatch(claim);
    }
    expect(rendered).toMatch(/no setup fee/i);
    expect(rendered).toMatch(/cancel anytime/i);
  });

  it("keeps the payment qualifier and the policy link", () => {
    expect(PAGE).toMatch(/PAYMENT_QUALIFIER/);
    expect(PAGE).toMatch(/href="\/privacy"/);
  });

  it("closes on the walkthrough conversion, with no slogan above it", () => {
    expect("filmClosingLine" in POSITIONING).toBe(false);
    expect(PAGE).toMatch(/POSITIONING\.walkthroughHeading/);
    const close = PAGE.slice(PAGE.indexOf("── 8. Walkthrough CTA"));
    expect(close.slice(0, close.indexOf("</Section>"))).not.toMatch(/<Eyebrow\b/);
  });
});

describe("the opening row and the film's band (MKT-03 revision 3)", () => {
  it("the band starts behind the film, at half its height, from the shell's own width", () => {
    const at = CSS.indexOf(".marketing-surface .mk-film-rise::before");
    expect(at, "the rise rule is gone").toBeGreaterThan(-1);
    const rule = CSS.slice(at, CSS.indexOf("}", at));
    expect(rule).toMatch(
      /padding-top:\s*calc\(min\(100%\s*-\s*clamp\(3rem,\s*14vw,\s*15rem\),\s*87\.5rem\)\s*\*\s*9\s*\/\s*32\)/,
    );
    expect(rule, "the rise must not measure the viewport").not.toMatch(/100vw/);
    expect(rule).toMatch(/background:\s*var\(--color-band\)/);
    expect(rule).toMatch(/background-clip:\s*content-box/);
    expect(rule, "paper painted over the band again").not.toMatch(/--color-paper/);
    const section = CSS.slice(CSS.indexOf(".marketing-surface .mk-film-rise {"), at);
    expect(section).toMatch(/background-color:\s*transparent/);
    expect(CSS).toMatch(/\.mk-shell\s*\{\s*width:\s*min\(100%\s*-\s*clamp\(3rem,\s*14vw,\s*15rem\),\s*87\.5rem\)/);
    expect(PAGE).toMatch(/<Section tone="band" className="mk-film-rise !pt-0">\s*<Container>\s*<ProductFilm autoplay bleed framed \/>/);
  });

  it("only a film on paper draws its own edge", () => {
    const player = stripComments(FILM_PLAYER);
    expect(player).toMatch(/framed \? "ring-1 ring-\[color:var\(--color-hairline-strong\)\]/);
    expect(player).toMatch(/framed = false/);
    expect(read("app/demo/page.tsx")).not.toMatch(/<ProductFilm[^>]*framed/);
  });
});

describe("CTA truthfulness: request, never book", () => {
  it("uses no 'Book … walkthrough' CTA anywhere on the surface", () => {
    expect(SURFACE).not.toMatch(/Book (a|the|your|a 15-minute)[^.]*walkthrough/i);
    expect(SURFACE).not.toMatch(/Book a 15-minute/i);
  });
});

describe("static rendering + no horizontal overflow", () => {
  it("main no longer hides horizontal overflow, because nothing overflows", () => {
    expect(PAGE).not.toMatch(/overflow-x-hidden/);
    const bleed = CSS.slice(CSS.indexOf(".marketing-surface .mk-bleed"));
    expect(bleed).toMatch(/margin-inline:\s*calc\(clamp\(3rem,\s*14vw,\s*15rem\)\s*\/\s*-2\)/);
    expect(bleed.slice(0, bleed.indexOf("}"))).not.toMatch(/100vw/);
    expect(CSS).toMatch(/\.mk-shell\s*\{\s*width:\s*min\(100%\s*-\s*clamp\(3rem,\s*14vw,\s*15rem\)/);
  });
  it("renders content statically visible (no opacity-gated reveal that can stick)", () => {
    expect(CSS).not.toMatch(/\[data-mreveal="0"\][^{]*\{[^}]*opacity:\s*0/);
    expect(CSS).not.toMatch(/\[data-assemble\]/);
    expect(CSS).not.toMatch(/\[data-thread\]/);
  });
});

describe("demo-data discipline", () => {
  it("uses only anonymized demo data in the product visual", () => {
    expect(VISUAL).toMatch(/Maya R\./);
    expect(VISUAL).toMatch(/L-204/);
  });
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

  it("every product asset carries the film's own demo-data label, verbatim", () => {
    expect(POSITIONING.demoDataLabel).toBe("Demo data. Actual Hone application.");
    const player = stripComments(FILM_PLAYER);
    expect(
      (player.match(/POSITIONING\.demoDataLabel/g) ?? []).length,
      "the label must be rendered by the player exactly once",
    ).toBe(1);
    expect(player).toMatch(
      /<figcaption[^>]*>\s*\{POSITIONING\.demoDataLabel\}\s*<\/figcaption>\s*<\/figure>/,
    );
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

  it("layout metadata carries no AI overclaim", () => {
    expect(LAYOUT).not.toMatch(/AI.powered|autonomous|diagnos/i);
  });
});
