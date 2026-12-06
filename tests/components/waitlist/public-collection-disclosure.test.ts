import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { WaitlistJoinForm } from "@/components/waitlist/waitlist-join-form";
import { CompleteProfilePanel } from "@/components/waitlist/complete-profile-panel";
import { ProfileFields } from "@/components/waitlist/profile-fields";
import { emptyJoinProfileDraft } from "@/lib/waitlist/join-profile";
import {
  JOIN_COLLECTION_NOTICE,
  PRIVACY_POLICY_PATH,
} from "@/lib/waitlist/join-copy";

const SURFACES = [
  {
    rel: "components/waitlist/waitlist-join-form.tsx",
    html: renderToStaticMarkup(
      createElement(WaitlistJoinForm, { collectsSmsConsent: true,
        studioName: "Willow",
        onSubmit: async () => ({ ok: true }) as const,
      }),
    ),
  },
  {
    rel: "components/waitlist/complete-profile-panel.tsx",
    html: renderToStaticMarkup(
      createElement(CompleteProfilePanel, { collectsSmsConsent: true,
        studioName: "Willow",
        stored: { legacyName: "Sarah Jones", email: "sarah@example.com" },
        onSubmit: async () => ({ ok: true }) as const,
      }),
    ),
  },
] as const;

const sourceOf = (rel: string) => readFileSync(path.join(process.cwd(), rel), "utf8");

function visibleText(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;|&#39;|&rsquo;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function elementContents(html: string, tag: string, testId: string): string | null {
  const open = new RegExp(`<${tag}[^>]*data-testid="${testId}"[^>]*>`);
  const found = html.match(open);
  if (!found || found.index === undefined) return null;
  const start = found.index + found[0].length;
  const scanner = new RegExp(`<(/?)${tag}\\b[^>]*?(/?)>`, "g");
  scanner.lastIndex = start;
  let depth = 1;
  let step: RegExpExecArray | null;
  while ((step = scanner.exec(html)) !== null) {
    if (step[2] === "/") continue;
    depth += step[1] === "/" ? -1 : 1;
    if (depth === 0) return html.slice(start, step.index);
  }
  return null;
}

describe("each current surface has EXACTLY ONE disclosure owner", () => {
  for (const { rel } of SURFACES) {
    describe(rel, () => {
      const source = sourceOf(rel);

      it("imports the owner it renders", () => {
        expect(source).toContain('from "@/components/waitlist/public-collection-submit"');
      });

      it("renders the owner exactly once — not zero, not twice", () => {
        expect(source.match(/<PublicCollectionSubmit\b/g) ?? []).toHaveLength(1);
      });

      it("holds no second local disclosure copy", () => {
        expect(source).not.toContain("JOIN_COLLECTION_NOTICE");
        expect(source).not.toContain(PRIVACY_POLICY_PATH);
        expect(source).not.toContain("Privacy Policy");
      });
    });
  }
});

describe("each current surface RENDERS the disclosure, adjacent to its submit", () => {
  for (const { rel, html } of SURFACES) {
    describe(rel, () => {
      const text = visibleText(html);

      it("renders the notice, naming the studio", () => {
        expect(html).toContain('data-testid="public-collection-notice"');
        expect(text).toContain(JOIN_COLLECTION_NOTICE);
        expect(text).toContain("Willow and Hone");
      });

      it("inherits the shared Privacy Policy destination", () => {
        expect(html).toContain('data-testid="public-collection-privacy-link"');
        expect(html).toMatch(
          new RegExp(`<a[^>]*href="${PRIVACY_POLICY_PATH}"[^>]*>\\s*Privacy Policy\\s*</a>`),
        );
      });

      it("the submit control and the notice are INSIDE the same owner container", () => {
        const owner = elementContents(html, "div", "public-collection-submit");
        expect(owner, "the owner container must be present and balanced").not.toBeNull();
        expect(owner!).toContain('type="submit"');
        expect(owner!).toContain('data-testid="public-collection-notice"');
      });

      it("the Privacy Policy link sits inside the DISCLOSURE region itself", () => {
        const owner = elementContents(html, "div", "public-collection-submit");
        const notice = elementContents(owner ?? "", "p", "public-collection-notice");
        expect(notice, "the notice must be present and balanced").not.toBeNull();
        expect(notice!).toContain(`href="${PRIVACY_POLICY_PATH}"`);
        expect(notice!).toContain("Privacy Policy");
      });

      it("renders ONE control, and it is explicitly the owner's submit", () => {
        const buttons = html.match(/<button[^>]*>/g) ?? [];
        expect(buttons).toHaveLength(1);
        expect(buttons[0]).toContain('type="submit"');
        expect(
          buttons.filter((b) => !/type="/.test(b)),
          "an untyped button inside a form submits by default",
        ).toEqual([]);
        expect(html.match(/<input[^>]*type="submit"/g) ?? []).toHaveLength(0);
      });

      it("renders the notice, the link and the control EXACTLY ONCE each", () => {
        expect(html.match(/data-testid="public-collection-notice"/g) ?? []).toHaveLength(1);
        expect(html.match(/href="\/privacy"/g) ?? []).toHaveLength(1);
        expect(html.match(/type="submit"/g) ?? []).toHaveLength(1);
      });
    });
  }
});

describe("the adjacency check itself refuses the shapes that broke it", () => {
  const BUTTON = '<button type="submit">Join</button>';
  const NOTICE =
    '<p data-testid="public-collection-notice">We share this with ' +
    '<a href="/privacy">Privacy Policy</a></p>';

  const NESTED = `<div data-testid="public-collection-submit">${BUTTON}${NOTICE}</div>`;
  const SIBLING = `<div data-testid="public-collection-submit">${BUTTON}</div>${NOTICE}`;
  const REMOVED = `<div data-testid="public-collection-submit">${BUTTON}</div>`;
  const DUPLICATED = `<div data-testid="public-collection-submit">${BUTTON}${NOTICE}${NOTICE}</div>`;
  const WRAPPED = `<div data-testid="public-collection-submit">${BUTTON}<div class="x">${NOTICE}</div></div>`;

  const ownerOf = (html: string) => elementContents(html, "div", "public-collection-submit");

  it("ACCEPTS the shape that ships today", () => {
    expect(ownerOf(NESTED)).toContain('data-testid="public-collection-notice"');
    expect(ownerOf(NESTED)).toContain('type="submit"');
  });

  it("accepts a notice nested DEEPER inside the owner", () => {
    expect(ownerOf(WRAPPED)).toContain('data-testid="public-collection-notice"');
  });

  it("REJECTS the notice moved outside the owner container", () => {
    expect(ownerOf(SIBLING)).not.toContain('data-testid="public-collection-notice"');
    expect(ownerOf(SIBLING)).toContain('type="submit"');
  });

  it("REJECTS a removed notice", () => {
    expect(ownerOf(REMOVED)).not.toContain('data-testid="public-collection-notice"');
  });

  it("REJECTS a duplicated notice", () => {
    const owner = ownerOf(DUPLICATED) ?? "";
    expect(owner.match(/data-testid="public-collection-notice"/g) ?? []).toHaveLength(2);
    expect(DUPLICATED.match(/data-testid="public-collection-notice"/g) ?? []).toHaveLength(2);
  });

  it("fails closed on an absent or unbalanced container", () => {
    expect(ownerOf("<p>nothing here</p>")).toBeNull();
    expect(ownerOf(`<div data-testid="public-collection-submit">${BUTTON}`)).toBeNull();
  });
});

describe("a NON-submission ProfileFields rendering acquires no disclosure", () => {
  const bare = renderToStaticMarkup(
    createElement(ProfileFields, { collectsSmsConsent: true,
      draft: emptyJoinProfileDraft(),
      errors: {},
      onChange: () => {},
    }),
  );

  it("renders the fields but no notice and no privacy link", () => {
    expect(bare).toContain('data-testid="waitlist-profile-fields"');
    expect(bare).not.toContain('data-testid="public-collection-notice"');
    expect(bare).not.toContain(PRIVACY_POLICY_PATH);
  });

  it("collects without submitting, so legal copy there would be a FALSE claim", () => {
    expect(bare.match(/<button[^>]*>/g) ?? []).toHaveLength(0);
    expect(bare).not.toContain('type="submit"');
    expect(sourceOf("components/waitlist/profile-fields.tsx")).not.toContain(
      "PublicCollectionSubmit",
    );
  });
});

describe("dormant presentation is not described as active production collection", () => {
  function walkFiles(dir: string, ext: ReadonlyArray<string>): string[] {
    const out: string[] = [];
    for (const entry of readdirSync(dir)) {
      const abs = path.join(dir, entry);
      if (statSync(abs).isDirectory()) out.push(...walkFiles(abs, ext));
      else if (ext.some((e) => abs.endsWith(e))) out.push(abs);
    }
    return out;
  }

  it("no WAIT-04 surface is reachable from a route", () => {
    const WAIT_04_SURFACES = [
      "components/waitlist/waitlist-join-form",
      "components/waitlist/complete-profile-panel",
      "components/waitlist/profile-fields",
      "components/waitlist/public-collection-submit",
      "components/waitlist/treatment-area-picker",
    ];
    const referencing = walkFiles(path.join(process.cwd(), "app"), [".ts", ".tsx"]).filter((f) => {
      const src = readFileSync(f, "utf8");
      return WAIT_04_SURFACES.some((surface) => src.includes(surface));
    });
    expect(referencing).toEqual([]);

    for (const surface of WAIT_04_SURFACES) {
      expect(
        readFileSync(path.join(process.cwd(), `${surface}.tsx`), "utf8").length,
        `${surface} no longer exists — the WAIT-04 guard list is stale`,
      ).toBeGreaterThan(0);
    }
  });

  it("the live Privacy Policy does NOT yet describe the WAIT-04 categories", () => {
    const policy = readFileSync(path.join(process.cwd(), "app/privacy/page.tsx"), "utf8");
    for (const premature of [
      "treatment areas and availability",
      "availability preference",
      "sms_consent_at",
    ]) {
      expect(policy).not.toContain(premature);
    }
  });

  it("the obligation to update it atomically is RECORDED", () => {
    const contract = readFileSync(
      path.join(process.cwd(), "lib/waitlist/profile-binding-contract.ts"),
      "utf8",
    );
    expect(contract).toContain("privacy_policy_describes_activated_collection");
    expect(contract).toMatch(/SAME change that activates collection/i);
  });

  it("the notice claims no present-tense production practice", () => {
    expect(JOIN_COLLECTION_NOTICE).not.toMatch(/we (already|currently) (store|collect)/i);
  });
});
