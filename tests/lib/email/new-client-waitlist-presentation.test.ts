import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  WAITLIST_SUBJECT_PREFIX,
  buildNewClientWaitlistClientEmail,
  buildNewClientWaitlistStudioEmail,
} from "@/lib/email/templates/new-client-waitlist";
import { studioPreheader } from "@/lib/email/preheader";
const SUBJECT_REF = / · Ref [2-9A-HJKMNP-Z]{6}$/;
function withoutRef(subject: string): string {
  expect(subject).toMatch(SUBJECT_REF);
  return subject.replace(SUBJECT_REF, "");
}
const STUDIO = "Willow Electrolysis";
const NAME = "Avery Chen";
const client = (over: Partial<{ studioName: string; name: string }> = {}) =>
  buildNewClientWaitlistClientEmail({ studioName: STUDIO, name: NAME, joinReference: "K3M9QX", ...over });
const studioEmail = (
  over: Partial<{ studioName: string; name: string; email: string; phone: string | null }> = {},
) =>
  buildNewClientWaitlistStudioEmail({
    joinReference: "K3M9QX",
    studioName: STUDIO,
    name: NAME,
    email: "avery@example.test",
    phone: null,
    ...over,
  });
describe("the subject and sender identity are UNCHANGED", () => {
  it("the client subject is exactly what production already sends", () => {
    expect(withoutRef(client().subject)).toBe("You're on the waitlist · Willow Electrolysis");
  });
  it("the studio notice keeps its filterable prefix", () => {
    expect(withoutRef(studioEmail().subject)).toBe(
      "[HONE WAITLIST] New client · Willow Electrolysis",
    );
    expect(studioEmail().subject.startsWith(WAITLIST_SUBJECT_PREFIX)).toBe(true);
  });
  it("neither template decides From or Reply-To", () => {
    const src = readFileSync(
      join(process.cwd(), "lib/email/templates/new-client-waitlist.ts"),
      "utf8",
    );
    expect(src).not.toMatch(/\bfrom\s*:/i);
    expect(src).not.toMatch(/replyTo|reply-to/i);
  });
});
describe("the client email adopts the Hone client-email shell", () => {
  const SHELL_TOKENS: ReadonlyArray<[string, string]> = [
    ["page background", "background:#FAFAF7"],
    ["centered 560px shell", "max-width:560px"],
    ["40px/20px page padding", "padding:40px 20px"],
    ["Georgia wordmark size", "font-size:18px"],
    ["Georgia headline size", "font-size:28px"],
    ["primary ink", "color:#0A0A0A"],
    ["secondary copy", "color:#6B6B6B"],
    ["separator rule", "1px solid #E5E2DA"],
    ["table layout, not divs", '<table role="presentation"'],
  ];
  it.each(SHELL_TOKENS)("carries the %s (%s)", (_label, token) => {
    expect(client().html).toContain(token);
  });
  it("opens with the Hone wordmark in Georgia", () => {
    const html = client().html;
    const wordmark = html.indexOf("Georgia, serif; font-weight:700; font-size:18px");
    expect(wordmark).toBeGreaterThan(-1);
    expect(html.slice(wordmark, wordmark + 160)).toContain("Hone");
    expect(wordmark).toBeLessThan(html.indexOf("font-size:28px"));
  });
  it("renders the headline, then the statement, and no greeting by name", () => {
    const html = client().html;
    const headline = html.indexOf("on the waitlist.");
    const statement = html.indexOf("new-client waitlist for");
    expect(headline).toBeGreaterThan(-1);
    expect(statement).toBeGreaterThan(headline);
    expect(html).not.toContain("Avery");
    expect(client().text).not.toContain("Avery");
  });
});
describe("the studio is identified prominently, not buried in a paragraph", () => {
  it("the studio appears in BOTH renderings", () => {
    const out = client();
    expect(out.text).toContain(STUDIO);
    expect(out.html).toContain(STUDIO);
  });
});
describe("the structured WHAT HAPPENS NEXT section", () => {
  it("carries the uppercase label in the shared label style", () => {
    const html = client().html;
    const idx = html.indexOf("What happens next");
    expect(idx).toBeGreaterThan(-1);
    const style = html.slice(Math.max(0, idx - 260), idx);
    expect(style).toContain("text-transform:uppercase");
    expect(style).toContain("letter-spacing:0.15em");
    expect(style).toContain("font-size:11px");
  });
  it.each([
    ["queue position", /\bposition\b|\byou are number\b|\b#\d+\b|\bin line\b/i],
    ["response-time promise", /within \d+|\b\d+ (hours|days|weeks)\b|shortly|soon/i],
    ["priority", /\bpriorit/i],
    ["estimated availability", /\bestimate|\bexpected\b|\blikely\b/i],
    ["marketing", /\bfollow us\b|\bnewsletter\b|\bsocial\b|\bInstagram\b/i],
    ["treatment advice", /\bshave\b|\bavoid\b|\bprepare\b|\bpre-?care\b|\baftercare\b/i],
  ])("makes no %s claim", (_label, forbidden) => {
    const out = client();
    expect(out.text).not.toMatch(forbidden);
    expect(out.html.replace(/style="[^"]*"/g, "")).not.toMatch(forbidden);
  });
});
describe("it still says no appointment exists", () => {
  it("implies no booking, reservation or confirmation anywhere", () => {
    const out = client();
    const prose = out.html.replace(/style="[^"]*"/g, "");
    for (const rendered of [out.text, prose]) {
      expect(rendered).not.toMatch(/\bconfirmed\b/i);
      expect(rendered).not.toMatch(/\byour appointment is\b/i);
      expect(rendered).not.toMatch(/\bsee you\b/i);
      expect(rendered).not.toMatch(/\byou(?:'re| are| have been) booked\b/i);
    }
  });
});
describe("NO call to action is introduced", () => {
  it("offers no portal, booking or scheduling affordance", () => {
    const prose = client().html.replace(/style="[^"]*"/g, "");
    for (const rendered of [client().text, prose]) {
      expect(rendered).not.toMatch(/\bbook now\b|\bschedule\b|\bchoose a time\b/i);
      expect(rendered).not.toMatch(/\bportal\b|\bsign in\b|\blog in\b/i);
    }
  });
});
describe("untrusted input is escaped in HTML and left bare in text", () => {
  it("a CLIENT NAME carrying markup reaches neither rendering of the client email", () => {
    const out = client({ name: '<script>alert(1)</script>' });
    expect(out.html).not.toContain("<script>");
    expect(out.html).not.toContain("&lt;script&gt;");
    expect(out.text).not.toContain("alert(1)");
  });
  it("escapes a STUDIO NAME carrying markup, including inside <strong>", () => {
    const out = client({ studioName: '<img src=x onerror=y>' });
    expect(out.html).not.toContain("<img");
    expect(out.html).toContain("<strong>&lt;img src=x onerror=y&gt;</strong>");
  });
  it("escapes every interpolated field of the STUDIO notice too", () => {
    const out = studioEmail({
      name: "<b>N</b>",
      email: '"e"@x.test',
      phone: "<i>555</i>",
      studioName: "<u>S</u>",
    });
    expect(out.html).not.toMatch(/<(b|i|u)>/);
    expect(out.html).toContain("&lt;b&gt;N&lt;/b&gt;");
    expect(out.html).toContain("&lt;i&gt;555&lt;/i&gt;");
    expect(out.html).toContain("&quot;e&quot;@x.test");
  });
  it("an unescaped field cannot reach the document: the title is escaped too", () => {
    const out = client({ studioName: '"><script>x</script>' });
    const title = out.html.slice(out.html.indexOf("<title>"), out.html.indexOf("</title>"));
    expect(title).not.toContain("<script");
    expect(title).toContain("&quot;&gt;");
  });
});
describe("DETERMINISM — the idempotency key is a digest of these bytes", () => {
  it("the same input renders byte-identical output, every time", () => {
    const a = client();
    const b = client();
    expect(b.subject).toBe(a.subject);
    expect(b.html).toBe(a.html);
    expect(b.text).toBe(a.text);
  });
  it("neither builder reads a clock, a random source or the environment", () => {
    const src = readFileSync(
      join(process.cwd(), "lib/email/templates/new-client-waitlist.ts"),
      "utf8",
    );
    const code = src
      .split("\n")
      .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
      .join("\n");
    expect(code).not.toMatch(/Date\.now|new Date|Math\.random|crypto\.|process\.env/);
    const imports = [...code.matchAll(/^import\s[^;]*?from\s+"([^"]+)"/gm)].map((m) => m[1]);
    expect(imports).toEqual(["@/lib/email/preheader", "@/lib/email/subject-reference", "@/lib/waitlist/sms-reconsent-copy"]);
    const reference = readFileSync(join(process.cwd(), "lib/email/subject-reference.ts"), "utf8");
    expect(reference).not.toMatch(/^import\s/m);
    const preheader = readFileSync(join(process.cwd(), "lib/email/preheader.ts"), "utf8");
    expect([...preheader.matchAll(/^import\s[^;]*?from\s+"([^"]+)"/gm)].map((m) => m[1])).toEqual(["@/lib/email/escape-html"]);
    const escape = readFileSync(join(process.cwd(), "lib/email/escape-html.ts"), "utf8");
    expect(escape).not.toMatch(/^import\s/m);
    expect(escape).not.toMatch(/Date\.now|new Date|Math\.random|crypto\.|process\.env/);
    expect(preheader).not.toMatch(/Date\.now|new Date|Math\.random|crypto\.|process\.env/);
    const reconsentCopy = readFileSync(join(process.cwd(), "lib/waitlist/sms-reconsent-copy.ts"), "utf8");
    expect(reconsentCopy).not.toMatch(/^import\s/m);
    expect(reconsentCopy).not.toMatch(/Date\.now|new Date|Math\.random|crypto\.|process\.env/);
  });
  it("different inputs still render different bytes", () => {
    expect(client({ studioName: "Other Studio" }).html).not.toBe(client().html);
    expect(studioEmail({ name: "Other Person" }).html).not.toBe(studioEmail().html);
    expect(client({ name: "Other Person" }).html).toBe(client().html);
  });
});
describe("the STUDIO notice conversion is styling-only", () => {
  it("its plain text carries the same facts, after the neutral opening", () => {
    expect(studioEmail({ phone: "555-0100" }).text).toBe(
      [
        studioPreheader("Willow Electrolysis"),
        "",
        "New-client waitlist request",
        "",
        "A new client joined the waitlist at Willow Electrolysis. Their details are below.",
        "",
        "Name: Avery Chen",
        "Email: avery@example.test",
        "Phone: 555-0100",
        "",
        "This is a waitlist request only.",
        "No appointment has been created.",
      ].join("\n"),
    );
  });
});
