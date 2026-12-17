import { describe, expect, it } from "vitest";
import { parseCareText } from "@/lib/email/render/care-text";
import { parseTemplateContent } from "@/lib/email/render/parse";
import { renderPreview, studioPostcareFacts } from "@/lib/email/render/preview";
import { TEMPLATES } from "@/lib/email/render/registry";

const NOW = new Date("2026-12-17T15:00:00Z");
const base = { name: "Sample Studio", timezone: "America/Toronto", address: null, contactEmail: "hello@sample.example" };

function render(postcare: Parameters<typeof studioPostcareFacts>[0]) {
  return renderPreview({
    templateKey: "postcare_aftercare",
    designKey: "hone_default",
    source: "studio",
    studio: { ...base, postcare: studioPostcareFacts(postcare) },
    test: false,
    assetOrigin: null,
    now: NOW,
  });
}

describe("aftercare template", () => {
  it("keeps the live subject and shows the studio's own aftercare wording, styled", () => {
    const r = render({
      postcare_aftercare_text: "Keep it dry.\nNo makeup today.\n\n- Use **SPF 30**\n- Skip the gym",
      postcare_warning_signs_text: "Swelling after three days.",
      postcare_product_recommendations_text: null,
    });
    expect(r.subject).toBe("A message from Sample Studio");
    expect(r.html).toContain("Keep it dry.<br/>No makeup today.");
    expect(r.html).toMatch(/<ul style="[^"]+"><li style="[^"]+">Use <strong>SPF 30<\/strong><\/li>/);
    expect(r.text).toContain("WHAT'S NOT NORMAL\nSwelling after three days.");
    expect(r.text).not.toContain("PRODUCT RECOMMENDATIONS");
  });

  it("always carries the medical-advice line, and it cannot be hidden", () => {
    const r = render({});
    expect(r.text).toContain("not a substitute for medical advice or emergency care");
    const content = TEMPLATES.postcare_aftercare.defaultContent();
    expect(parseTemplateContent(content, "postcare_aftercare")).not.toBeNull();
    const hidden = { ...content, sections: content.sections.map((s) => (s.kind === "notice" ? { ...s, hidden: true } : s)) };
    expect(parseTemplateContent(hidden, "postcare_aftercare")).toBeNull();
    const removed = { ...content, sections: content.sections.filter((s) => s.kind !== "notice") };
    expect(parseTemplateContent(removed, "postcare_aftercare")).toBeNull();
  });

  it("lets the owner hide care sections but never point one at another source", () => {
    const content = TEMPLATES.postcare_aftercare.defaultContent();
    const hidden = { ...content, sections: content.sections.map((s) => (s.kind === "careText" && s.source === "products" ? { ...s, hidden: true } : s)) };
    expect(parseTemplateContent(hidden, "postcare_aftercare")).not.toBeNull();
    const bad = { ...content, sections: content.sections.map((s) => (s.kind === "careText" && s.source === "products" ? { ...s, source: "notes" } : s)) };
    expect(parseTemplateContent(bad, "postcare_aftercare")).toBeNull();
  });

  it("links only https and mailto, in care wording and the review link", () => {
    const r = render({
      postcare_aftercare_text: "See [our guide](https://sample.example/care) or [old page](http://sample.example/old).",
      postcare_review_url: "http://sample.example/review",
    });
    expect(r.html).toContain('href="https://sample.example/care"');
    expect(r.html).not.toContain("http://sample.example/old");
    expect(r.html).toContain("old page");
    expect(r.html).not.toContain("Leave a review");
    const ok = render({ postcare_review_url: "https://sample.example/review", postcare_review_prompt_text: "Tell others about us." });
    expect(ok.html).toContain("Tell others about us.");
    expect(ok.html).toContain('href="https://sample.example/review"');
  });

  it("reads markdown-lite the way the live aftercare email does", () => {
    expect(parseCareText("a\nb\n\nc")).toEqual([
      { kind: "para", lines: [[{ type: "text", text: "a" }], [{ type: "text", text: "b" }]] },
      { kind: "para", lines: [[{ type: "text", text: "c" }]] },
    ]);
    expect(parseCareText("- one\n\n- two")).toEqual([{ kind: "list", items: [[{ type: "text", text: "one" }], [{ type: "text", text: "two" }]] }]);
    expect(parseCareText("   ")).toEqual([]);
    expect(parseCareText("[a](http://x.example) [b](https://x.example)")).toEqual([
      { kind: "para", lines: [[{ type: "text", text: "a" }, { type: "text", text: " " }, { type: "link", href: "https://x.example", text: "b" }]] },
    ]);
  });
});
