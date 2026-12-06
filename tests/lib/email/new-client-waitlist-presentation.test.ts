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

  it("is no longer the old bare-div template", () => {
    const html = client().html;
    expect(html).not.toContain('<div style="max-width:560px; margin:0 auto;');
    expect(html).not.toContain("padding:24px; background-color:#FAFAF7");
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
  it("the studio name carries SEMANTIC strong emphasis", () => {
    expect(client().html).toContain(`<strong>${STUDIO}</strong>`);
  });

  it("the footer states the studio, uppercase, above the Hone attribution", () => {
    const html = client().html;
    expect(html).toContain(`${STUDIO} via Hone`);
    const footerIdx = html.lastIndexOf(`${STUDIO} via Hone`);
    expect(html.slice(footerIdx - 300, footerIdx)).toContain("text-transform:uppercase");
  });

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

  it("states the SAME promise the email has always made, and no more", () => {
    const out = client();
    for (const rendered of [out.text, out.html]) {
      expect(rendered).toContain(
        "contact you when consultation and treatment availability can be offered",
      );
    }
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
  it("states both facts, as separate lines, in both renderings", () => {
    const out = client();
    for (const rendered of [out.text, out.html]) {
      expect(rendered).toContain("No appointment has been booked.");
      expect(rendered).toContain("No appointment time has been reserved.");
    }
  });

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

  it("keeps the no-resubmission reassurance", () => {
    const out = client();
    expect(out.text).toContain("You don't need to submit the waitlist form again.");
    expect(out.html).toContain("need to submit the waitlist form again.");
  });
});

describe("NO call to action is introduced", () => {
  it("contains no link, button or href at all", () => {
    const out = client();
    expect(out.html).not.toContain("<a ");
    expect(out.html).not.toContain("href");
    expect(out.html).not.toMatch(/https?:\/\//);
    expect(out.text).not.toMatch(/https?:\/\//);
  });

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

  it("escapes quotes and ampersands in both fields", () => {
    expect(client({ studioName: "Willow & Co" }).html).toContain("<strong>Willow &amp; Co</strong>");
    expect(studioEmail({ name: 'A & B "C"' }).html).toContain("A &amp; B &quot;C&quot;");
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

  it("the studio notice is byte-identical too", () => {
    expect(studioEmail()).toEqual(studioEmail());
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
    expect(imports).toEqual(["@/lib/email/preheader", "@/lib/email/subject-reference"]);
    const reference = readFileSync(join(process.cwd(), "lib/email/subject-reference.ts"), "utf8");
    expect(reference).not.toMatch(/^import\s/m);
    const preheader = readFileSync(join(process.cwd(), "lib/email/preheader.ts"), "utf8");
    expect(preheader).not.toMatch(/^import\s/m);
    expect(preheader).not.toMatch(/Date\.now|new Date|Math\.random|crypto\.|process\.env/);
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

  it("still renders the absent-phone fallback", () => {
    expect(studioEmail({ phone: null }).text).toContain("Phone: Not provided");
    expect(studioEmail({ phone: null }).html).toContain("Not provided");
  });

  it("carries the same shell as the client email", () => {
    const html = studioEmail().html;
    expect(html).toContain("background:#FAFAF7");
    expect(html).toContain("max-width:560px");
    expect(html).toContain('<table role="presentation"');
    expect(html).toContain("font-size:28px");
  });

  it("stays operator-facing: it is attributed to Hone, not to the studio", () => {
    const html = studioEmail().html;
    expect(html).not.toContain(`${STUDIO} via Hone`);
  });
});
