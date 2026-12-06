import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildWaitlistInvitationEmail,
  waitlistInvitationSubject,
} from "@/lib/email/templates/waitlist-invitation";
import {
  buildWaitlistRecipientProofEmail,
  minutesPhrase,
} from "@/lib/email/templates/waitlist-recipient-proof";
import {
  MAX_DISPLAY_NAME_LENGTH,
  buildFromHeader,
  sanitizeStudioDisplayName,
} from "@/lib/email/studio-identity";

const SUBJECT_REF = / · Ref [2-9A-HJKMNP-Z]{6}$/;
function withoutRef(subject: string): string {
  expect(subject).toMatch(SUBJECT_REF);
  return subject.replace(SUBJECT_REF, "");
}

const URL = "https://example.test/waitlist/invitation/RAWTOKEN";
const EXPIRY_LABEL = "Thursday, September 10, 2026 at 1:00 PM EDT";

const STUDIO = "Willow Electrolysis";

describe("waitlist invitation email", () => {
  const build = (over: Partial<Parameters<typeof buildWaitlistInvitationEmail>[0]> = {}) =>
    buildWaitlistInvitationEmail({
      invitationReference: "K3M9QX",
      studioName: STUDIO,
      invitationUrl: URL,
      expiresAtLabel: EXPIRY_LABEL,
      ...over,
    });

  it("NAMES THE STUDIO IN THE SUBJECT, exactly as resolved", () => {
    expect(waitlistInvitationSubject(STUDIO)).toBe(
      "Your invitation to book a consultation with Willow Electrolysis",
    );
    expect(build().subject).toContain(STUDIO);
    expect(build().subject).not.toContain("[HONE WAITLIST]");
  });

  it("names the studio in the heading, the lead sentence and the footer", () => {
    const out = build();
    for (const rendered of [out.text, out.html]) {
      expect(rendered).toContain("Willow Electrolysis has invited you to book.");
      expect(rendered).toContain(
        "A consultation opening is available at Willow Electrolysis.",
      );
      expect(rendered).toContain("Choose a time that works for you.");
      expect(rendered).toContain("Willow Electrolysis via Hone");
    }
  });

  it("puts the studio name BEFORE the link and before the CTA, in both bodies", () => {
    const out = build();
    expect(out.text.indexOf(STUDIO)).toBeGreaterThan(-1);
    expect(out.text.indexOf(STUDIO)).toBeLessThan(out.text.indexOf(URL));

    const firstStudio = out.html.indexOf(STUDIO);
    const ctaIdx = out.html.indexOf("Choose a consultation time");
    const firstUrl = out.html.indexOf(URL);
    expect(firstStudio).toBeGreaterThan(-1);
    expect(ctaIdx).toBeGreaterThan(-1);
    expect(firstStudio).toBeLessThan(ctaIdx);
    expect(firstStudio).toBeLessThan(firstUrl);
  });

  it("the CTA never has to be followed to learn who is inviting — and says so no more", () => {
    const out = build();
    expect(out.html).toContain("Choose a consultation time");
    expect(out.text).not.toContain("which studio is offering");
    expect(out.html).not.toContain("which studio is offering");
    const withoutLinks = out.text.split(URL).join("");
    expect(withoutLinks).toContain(STUDIO);
  });

  it("leaves an ordinary studio name completely unchanged", () => {
    expect(waitlistInvitationSubject(STUDIO)).toBe(
      "Your invitation to book a consultation with Willow Electrolysis",
    );
    const out = build();
    expect(out.subject).toContain("Willow Electrolysis");
    expect(out.text).toContain("Willow Electrolysis has invited you to book.");
    expect(out.html).toContain("Willow Electrolysis via Hone");
  });

  it("NO CR, LF or control character can reach the Subject", () => {
    const CR = String.fromCharCode(13);
    const LF = String.fromCharCode(10);
    const NUL = String.fromCharCode(0);
    const hostile = `Willow${CR}${LF}Bcc: attacker@evil.test${NUL}`;

    const subject = waitlistInvitationSubject(hostile);
    expect(subject).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
    expect(subject).toContain("Willow");
    expect(subject).not.toContain("Bcc:");
    expect(subject).not.toContain(":");

    const out = build({ studioName: hostile });
    for (const rendered of [out.subject, out.text, out.html]) {
      expect(rendered).not.toContain(CR);
      expect(rendered).not.toContain(NUL);
    }
    const headingLine = out.text.split(LF).find((l) => l.includes("has invited you to book.")) ?? "";
    expect(headingLine).toContain("has invited you to book.");
    expect(headingLine).not.toContain("Bcc:");
  });

  it("BOUNDS an overlong studio name at the canonical limit", () => {
    const subject = waitlistInvitationSubject("W".repeat(400));
    const rendered = subject.replace(
      "Your invitation to book a consultation with ",
      "",
    );
    expect(rendered.length).toBe(MAX_DISPLAY_NAME_LENGTH);
    expect(subject.length).toBeLessThan(200);
  });

  it("uses the CANONICAL sanitizer, so the Subject agrees with the From header", () => {
    const hostile = `Willow${String.fromCharCode(13)}${String.fromCharCode(10)}X   (Downtown)`;
    const canonical = sanitizeStudioDisplayName(hostile);
    expect(canonical).not.toBeNull();
    expect(waitlistInvitationSubject(hostile)).toBe(
      `Your invitation to book a consultation with ${canonical}`,
    );
    expect(buildFromHeader(hostile)).toContain(canonical as string);
  });

  it("a name that sanitizes to NOTHING lands on the unidentified fallback", () => {
    const out = build({ studioName: String.fromCharCode(13, 10, 9) + "<>[]" });
    expect(withoutRef(out.subject)).toBe("Your invitation to book");
    expect(out.text).toContain("A spot is available.");
  });

  it("the Subject still identifies the studio before any click", () => {
    const out = build();
    expect(out.subject).toContain(STUDIO);
    expect(out.subject.indexOf(STUDIO)).toBeGreaterThan(-1);
    expect(out.subject).not.toContain("http");
    expect(out.text.indexOf(STUDIO)).toBeLessThan(out.text.indexOf(URL));
  });

  it("markup in a studio name is REMOVED before it is ever escaped", () => {
    const out = build({ studioName: "<script>alert(1)</script><img src=x onerror=y>" });
    expect(out.html).not.toContain("<script>");
    expect(out.html).not.toContain("<img");
    expect(out.html).not.toContain("onerror=y>");
    expect(out.html).not.toContain("&lt;script&gt;");
    expect(out.subject).not.toMatch(/[\r\n]/);
  });

  it("HTML ESCAPING IS STILL LIVE for what the sanitizer legitimately keeps", () => {
    const out = build({ studioName: 'Willow & Co "Downtown"' });
    expect(out.html).toContain("Willow &amp; Co Downtown");
    expect(out.html).not.toContain("Willow & Co");
    expect(out.html).not.toContain("&quot;");
    expect(out.text).toContain("Willow & Co Downtown");
  });

  it("falls back to the unidentified copy when no studio name is resolved", () => {
    const out = build({ studioName: "   " });
    expect(withoutRef(out.subject)).toBe("Your invitation to book");
    expect(out.text).toContain("A spot is available.");
    expect(out.text).not.toContain(" at .");
    expect(out.text).not.toMatch(/with\s*$/m);
  });

  it("carries the invitation URL in both bodies", () => {
    const out = build();
    expect(out.text).toContain(URL);
    expect(out.html).toContain(URL);
  });

  it("carries NO proof code, and the raw token appears ONLY inside the URL", () => {
    const out = build();
    const TOKEN = "RAWTOKEN";

    const tokenHits = (t: string) => t.split(TOKEN).length - 1;
    const urlHits = (t: string) => t.split(URL).length - 1;
    expect(tokenHits(out.text)).toBe(urlHits(out.text));
    expect(tokenHits(out.html)).toBe(urlHits(out.html));
    expect(out.subject).not.toContain(TOKEN);

    for (const rendered of [out.subject, out.text, out.html]) {
      expect(rendered.split(URL).join(" ")).not.toMatch(/\bcode\b/i);
    }

    expect(out.text.split(URL).join(" ")).not.toMatch(/\b[A-Z0-9]{6,8}\b/);

    const proof = buildWaitlistRecipientProofEmail({
      studioName: STUDIO,
      code: "H4K2QF7P",
      windowMinutes: 15,
      action: "book",
    });
    expect(proof.text).toContain("H4K2QF7P");
    for (const rendered of [out.subject, out.text, out.html]) {
      expect(rendered).not.toContain("H4K2QF7P");
    }
  });

  it("tells the recipient the link alone will not complete anything", () => {
    const out = build();
    expect(out.text).toContain("opening the link is not enough on its own");
    expect(out.html).toContain("opening the link is not enough on its own");
  });

  it("states that verification is REQUIRED, in mechanism-neutral words", () => {
    const out = build();
    for (const rendered of [out.text, out.html]) {
      expect(rendered).toContain(
        "you will need to verify this email address",
      );
      expect(rendered).not.toMatch(/\bmay ask\b/);
      expect(rendered).not.toMatch(/\bmay be asked\b/);
      expect(rendered).not.toContain("confirmation code");
      expect(rendered).not.toContain("short code");
    }
  });

  it("keeps the CONSULTATION TYPE generic — never names a modality", () => {
    const out = build();
    expect(withoutRef(out.subject)).toBe(
      "Your invitation to book a consultation with Willow Electrolysis",
    );
    const withoutStudio = [out.subject, out.text, out.html]
      .map((r) => r.split(STUDIO).join("«studio»"))
      .join("\n");
    for (const modality of [
      "electrolysis",
      "laser",
      "skincare",
      "waxing",
      "thermolysis",
      "galvanic",
    ]) {
      expect(withoutStudio.toLowerCase()).not.toContain(modality);
    }
  });

  it("renders the caller's absolute expiry and hard-codes no TTL", () => {
    const out = build({ expiresAtLabel: "Tuesday, September 8, 2026 at 9:00 AM EDT" });
    expect(out.text).toContain("expires Tuesday, September 8, 2026 at 9:00 AM EDT");
    expect(out.html).toContain("expires Tuesday, September 8, 2026 at 9:00 AM EDT");
    expect(out.text).not.toContain("72");
    expect(out.text).not.toMatch(/expires in \d+/);
  });

  it("escapes the URL", () => {
    const out = build({ invitationUrl: 'https://h/w/T"><script>alert(1)</script>' });
    expect(out.html).not.toContain("<script>");
    expect(out.html).toContain("&lt;script&gt;");
  });

  it("is a pure function — same inputs, byte-identical output", () => {
    expect(build()).toEqual(build());
  });
});

describe("the templates cannot send, so these tests cannot either", () => {
  it("neither template module imports a provider, a client, or any I/O", () => {
    for (const rel of [
      "lib/email/templates/waitlist-invitation.ts",
      "lib/email/templates/waitlist-recipient-proof.ts",
    ]) {
      const src = readFileSync(join(process.cwd(), rel), "utf8");
      const code = src
        .split("\n")
        .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
        .join("\n");
      const imports = [...code.matchAll(/^import\s[^;]*?from\s+"([^"]+)"/gm)].map(
        (m) => m[1],
      );
      expect(imports, `${rel} may only import pure siblings`).toEqual(
        imports.filter((i) => i === "@/lib/email/studio-identity" || i === "@/lib/email/preheader" || i === "@/lib/email/subject-reference"),
      );
      expect(code, `${rel} must not read env`).not.toMatch(/process\.env/);
      expect(code, `${rel} must not reach a provider`).not.toMatch(
        /resend|Resend|fetch\(|sendEmail|transport/,
      );
      expect(code, `${rel} must not touch the filesystem`).not.toMatch(
        /readFileSync|writeFileSync/,
      );
    }
    const preheaderSrc = readFileSync(join(process.cwd(), "lib/email/preheader.ts"), "utf8");
    expect(preheaderSrc).not.toMatch(/^import\s/m);
    expect(preheaderSrc).not.toMatch(/process\.env|Date\.now|new Date|Math\.random/);
    expect(readFileSync(join(process.cwd(), "lib/email/subject-reference.ts"), "utf8")).not.toMatch(/^import\s/m);
  });
});

describe("waitlist recipient proof email", () => {
  const base = {
    studioName: "Willow",
    code: "H4K2QF7P",
    windowMinutes: 20,
    action: "book" as const,
  };

  it("renders the code the caller supplied, in both bodies", () => {
    const out = buildWaitlistRecipientProofEmail(base);
    expect(out.text).toContain("H4K2QF7P");
    expect(out.html).toContain("H4K2QF7P");
  });

  it("NEVER puts the code in the subject", () => {
    const out = buildWaitlistRecipientProofEmail(base);
    expect(out.subject).toBe("Your Willow confirmation code");
    expect(out.subject).not.toContain(base.code);
  });

  it("NEVER carries the invitation URL — that would rejoin the two factors", () => {
    const out = buildWaitlistRecipientProofEmail(base);
    expect(out.text).not.toContain(URL);
    expect(out.html).not.toContain(URL);
    expect(out.text).not.toMatch(/https?:\/\//);
    expect(out.html).not.toMatch(/href=/);
  });

  it("states the consequence, and distinguishes decline from book", () => {
    const book = buildWaitlistRecipientProofEmail(base);
    const decline = buildWaitlistRecipientProofEmail({
      ...base,
      action: "decline",
    });
    expect(book.text).toContain("book your consultation with Willow");
    expect(decline.text).toContain("turn down the opening at Willow");
    expect(decline.text).not.toContain("book your consultation");
  });

  it("says an earlier code has stopped working", () => {
    const out = buildWaitlistRecipientProofEmail(base);
    expect(out.text).toContain("any earlier code has already stopped working");
    expect(out.html).toContain("any earlier code has already stopped working");
  });

  it("says the code is single-use and renders the caller's TTL", () => {
    const out = buildWaitlistRecipientProofEmail(base);
    expect(out.text).toContain("expires in 20 minutes");
    expect(out.text).toContain("used once");
  });

  it("reassures a recipient who did not request it", () => {
    const out = buildWaitlistRecipientProofEmail(base);
    expect(out.text).toContain("nothing will happen without the code");
  });

  it("escapes a studio name that would otherwise inject markup", () => {
    const out = buildWaitlistRecipientProofEmail({
      ...base,
      studioName: '"><img src=x onerror=alert(1)>',
    });
    expect(out.html).not.toContain("<img");
    expect(out.html).toContain("&lt;img");
  });
});

describe("minutesPhrase", () => {
  it("renders whole minutes and singularises one", () => {
    expect(minutesPhrase(30)).toBe("30 minutes");
    expect(minutesPhrase(1)).toBe("1 minute");
    expect(minutesPhrase(19.6)).toBe("19 minutes");
  });

  it("never renders a zero or negative window", () => {
    expect(minutesPhrase(0)).toBe("a few minutes");
    expect(minutesPhrase(-5)).toBe("a few minutes");
    expect(minutesPhrase(0.4)).toBe("a few minutes");
    expect(minutesPhrase(Number.NaN)).toBe("a few minutes");
    expect(minutesPhrase(Number.POSITIVE_INFINITY)).toBe("a few minutes");
  });
});
