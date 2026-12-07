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

// The email subject sweep appends a per-event reference (lib/email/subject-reference.ts):
// the wording below is unchanged, and the reference is checked for its shape.
const SUBJECT_REF = / · Ref [2-9A-HJKMNP-Z]{6}$/;
function withoutRef(subject: string): string {
  expect(subject).toMatch(SUBJECT_REF);
  return subject.replace(SUBJECT_REF, "");
}

// WAIT DELIVERY-01. These two templates are the visible half of a design whose
// whole point is that the invitation link and the recipient proof are SEPARATE
// authorities. The tests below are mostly about what must NOT appear in each
// message, because that is where the separation is actually enforced: a
// template that helpfully included the other factor would silently collapse
// two channels into one and nothing else in the stack would notice.
//
// Pure templates: no provider, no I/O, no env. Nothing here can send email.

const URL = "https://example.test/waitlist/invitation/RAWTOKEN";
// An ABSOLUTE instant, already formatted by the caller in the studio's zone.
// Not a duration: a duration is only true at one moment, and a delayed send
// makes it false.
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

  // =========================================================================
  // P1 CLIENT TRUST — the studio is identifiable BEFORE any click
  // =========================================================================
  //
  // THE DEFECT THIS REPLACES. The subject was the constant "Your invitation to
  // book", the body named no studio, and a line said "Opening the link will
  // show you which studio is offering it." A real prospect could not tell who
  // was writing until after clicking an unfamiliar link. That is the shape of
  // a phishing message.
  //
  // THE RULE THESE ASSERTIONS REPLACE. The previous suite asserted "renders NO
  // studio-derived value anywhere" — and did so by checking the output did not
  // contain "Willow" when no studio name was ever passed in. The template took
  // no studio parameter at all, so that assertion could not fail. It is
  // retired, not weakened: the idempotency argument behind it is answered in
  // the template header and in lib/waitlist/delivery/send.ts, and the
  // byte-stability it was protecting is now proved where it actually lives —
  // across a same-invocation retry, in tests/lib/waitlist/delivery-send.test.ts.

  it("NAMES THE STUDIO IN THE SUBJECT, exactly as resolved", () => {
    expect(waitlistInvitationSubject(STUDIO)).toBe(
      "Your invitation to book a consultation with Willow Electrolysis",
    );
    expect(build().subject).toContain(STUDIO);
    // Operator inbox-rule vocabulary stays on the studio-facing notification.
    expect(build().subject).not.toContain("[HONE WAITLIST]");
  });

  it("puts the studio name BEFORE the link and before the CTA, in both bodies", () => {
    // Ordering is the whole point: identity has to be readable in the part of
    // the message a cautious recipient reads before deciding to click.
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

  // =========================================================================
  // HEADER SAFETY — the canonical sanitizer, reused not reimplemented
  // =========================================================================
  //
  // `studios.name` is operator-supplied and unconstrained by the database or
  // updateStudioAction. Before this, the Subject took a bare trim() of it.
  // Sanitizing is for the HEADER; escaping is for the MARKUP; the template
  // does both and neither substitutes for the other.

  it("leaves an ordinary studio name completely unchanged", () => {
    // The sanitizer must not be a tax on well-behaved studios.
    expect(waitlistInvitationSubject(STUDIO)).toBe(
      "Your invitation to book a consultation with Willow Electrolysis",
    );
    const out = build();
    expect(out.subject).toContain("Willow Electrolysis");
    expect(out.text).toContain("Willow Electrolysis has invited you to book.");
    expect(out.html).toContain("Willow Electrolysis via Hone");
  });

  it("NO CR, LF or control character can reach the Subject", () => {
    // The header-splitting case. Built from char codes so the payload cannot
    // be silently normalised by an editor or a formatter.
    const CR = String.fromCharCode(13);
    const LF = String.fromCharCode(10);
    const NUL = String.fromCharCode(0);
    const hostile = `Willow${CR}${LF}Bcc: attacker@evil.test${NUL}`;

    const subject = waitlistInvitationSubject(hostile);
    expect(subject).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
    expect(subject).toContain("Willow");
    // The payload cannot FORM a header, which is the actual contract: no line
    // break to start one and no colon to name one. The words survive as inert
    // display text ("Bcc attacker evil.test") and that is fine — a display
    // name is not parsed, it is shown.
    expect(subject).not.toContain("Bcc:");
    expect(subject).not.toContain(":");

    const out = build({ studioName: hostile });
    for (const rendered of [out.subject, out.text, out.html]) {
      expect(rendered).not.toContain(CR);
      expect(rendered).not.toContain(NUL);
    }
    // The text body is newline-delimited by construction, so assert on the
    // studio-bearing line rather than the whole document. Since #828 the text
    // part opens with the neutral preheader line, so find the heading by its
    // words rather than by position.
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
    // The cap is the canonical constant, not a number restated here.
    expect(subject.length).toBeLessThan(200);
  });

  it("uses the CANONICAL sanitizer, so the Subject agrees with the From header", () => {
    // The anti-drift assertion. If this template ever grows its own sanitizer,
    // the two definitions of "safe" diverge and this fails.
    const hostile = `Willow${String.fromCharCode(13)}${String.fromCharCode(10)}X   (Downtown)`;
    const canonical = sanitizeStudioDisplayName(hostile);
    expect(canonical).not.toBeNull();
    expect(waitlistInvitationSubject(hostile)).toBe(
      `Your invitation to book a consultation with ${canonical}`,
    );
    expect(buildFromHeader(hostile)).toContain(canonical as string);
  });

  it("a name that sanitizes to NOTHING lands on the unidentified fallback", () => {
    // A name made only of control characters and specials is, after
    // sanitizing, no name at all — and must not render "...consultation with ".
    const out = build({ studioName: String.fromCharCode(13, 10, 9) + "<>[]" });
    expect(withoutRef(out.subject)).toBe("Your invitation to book");
    expect(out.text).toContain("A spot is available.");
  });

  it("the Subject still identifies the studio before any click", () => {
    // The P1 property, re-asserted after sanitizing: the whole change must not
    // have cost the thing it was made for.
    const out = build();
    expect(out.subject).toContain(STUDIO);
    expect(out.subject.indexOf(STUDIO)).toBeGreaterThan(-1);
    // Nothing in the subject is a link, so identity needs no click at all.
    expect(out.subject).not.toContain("http");
    expect(out.text.indexOf(STUDIO)).toBeLessThan(out.text.indexOf(URL));
  });

  it("markup in a studio name is REMOVED before it is ever escaped", () => {
    // Two layers, and the outer one now fires first. sanitizeStudioDisplayName
    // deletes the angle brackets and quotes outright, so by the time
    // escapeHtml runs there is no markup left to escape — a stronger outcome
    // than escaping it, and the reason this no longer asserts "&lt;script&gt;".
    const out = build({ studioName: "<script>alert(1)</script><img src=x onerror=y>" });
    expect(out.html).not.toContain("<script>");
    expect(out.html).not.toContain("<img");
    expect(out.html).not.toContain("onerror=y>");
    // Nothing angle-bracketed survived from the input at all.
    expect(out.html).not.toContain("&lt;script&gt;");
    // And the Subject carries no line break that could split a header.
    expect(out.subject).not.toMatch(/[\r\n]/);
  });

  it("falls back to the unidentified copy when no studio name is resolved", () => {
    // A studio with no name is a data defect. The degenerate case renders the
    // previous wording rather than an odd half-sentence like "with ".
    const out = build({ studioName: "   " });
    expect(withoutRef(out.subject)).toBe("Your invitation to book");
    expect(out.text).toContain("A spot is available.");
    expect(out.text).not.toContain(" at .");
    expect(out.text).not.toMatch(/with\s*$/m);
  });

  // =========================================================================
  // UNCHANGED CONTRACTS — the separation this template exists to protect
  // =========================================================================

  it("carries the invitation URL in both bodies", () => {
    const out = build();
    expect(out.text).toContain(URL);
    expect(out.html).toContain(URL);
  });

  it("carries NO proof code, and the raw token appears ONLY inside the URL", () => {
    // The two factors must not meet in one message. The invitation RESOLVES;
    // only the separately delivered proof authorises a mutation.
    //
    // Checked by SUBTRACTION rather than by a code-shaped regex over the whole
    // body: the invitation token is itself an uppercase run, so a naive
    // "no [A-Z0-9]{6,8}" assertion fires on the one credential that IS
    // authorised here. Remove the authorised URL first; whatever is left must
    // carry no credential at all.
    const out = build();
    const TOKEN = "RAWTOKEN";

    // The token travels only as part of the URL, never loose in the copy.
    const tokenHits = (t: string) => t.split(TOKEN).length - 1;
    const urlHits = (t: string) => t.split(URL).length - 1;
    expect(tokenHits(out.text)).toBe(urlHits(out.text));
    expect(tokenHits(out.html)).toBe(urlHits(out.html));
    expect(out.subject).not.toContain(TOKEN);

    // No mention of a code anywhere, in any body.
    for (const rendered of [out.subject, out.text, out.html]) {
      expect(rendered.split(URL).join(" ")).not.toMatch(/\bcode\b/i);
    }

    // The code-SHAPE check runs on the TEXT body only. The HTML carries inline
    // styling whose hex colours (#0A0A0A, #FAFAF7, #E5E2DA...) are themselves
    // six-character uppercase runs, so the same regex over the HTML fires on
    // the stylesheet and proves nothing.
    expect(out.text.split(URL).join(" ")).not.toMatch(/\b[A-Z0-9]{6,8}\b/);

    // The falsifiable half: a real code, rendered by the sibling template for
    // the same studio, must appear nowhere in the invitation. If the two
    // templates ever converge, this fails for the right reason.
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

  it("keeps the CONSULTATION TYPE generic — never names a modality", () => {
    // Codex P2 on the first pass. A new-client waitlist invitation is issued
    // for any service isConsultationService accepts, and that predicate keys
    // on the `consultation` MODALITY, not on the name: a service called
    // "Laser" with consultation modality is pinned as eligible in
    // tests/db/waitlist-admission-command.db.test.ts. "An electrolysis
    // consultation" therefore misdescribed the appointment for every studio
    // that is not an electrolysis studio.
    const out = build();
    expect(withoutRef(out.subject)).toBe(
      "Your invitation to book a consultation with Willow Electrolysis",
    );
    // The studio may legitimately have a modality in its NAME, which is why
    // this checks the template's own words rather than the whole string.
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

  it("escapes the URL", () => {
    const out = build({ invitationUrl: 'https://h/w/T"><script>alert(1)</script>' });
    expect(out.html).not.toContain("<script>");
    expect(out.html).toContain("&lt;script&gt;");
  });

  it("is a pure function — same inputs, byte-identical output", () => {
    // The property the retired "no studio-derived value" rule was really
    // protecting. It holds for ANY input, including a studio name: what the
    // event-only idempotency key needs is that one invocation's payload does
    // not change under it, and a pure builder gives that unconditionally.
    expect(build()).toEqual(build());
  });
});

describe("the templates cannot send, so these tests cannot either", () => {
  it("neither template module imports a provider, a client, or any I/O", () => {
    // Requirement: no real email is sent by tests. The structural half —
    // asserted on the source because that is the only place "this module has
    // no way to reach the network" is visible. The behavioural half is in
    // tests/lib/waitlist/delivery-send.test.ts, where every send injects a
    // recording transport.
    for (const rel of [
      "lib/email/templates/waitlist-invitation.ts",
      "lib/email/templates/waitlist-recipient-proof.ts",
    ]) {
      const src = readFileSync(join(process.cwd(), rel), "utf8");
      const code = src
        .split("\n")
        .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
        .join("\n");
      // NOT "imports nothing": the invitation template imports the canonical
      // sanitizer from lib/email/studio-identity.ts, and both templates import
      // the neutral preheader from lib/email/preheader.ts (#828), which imports
      // nothing at all (pinned below). The property that matters is that
      // nothing reachable from here can send, read the filesystem or read the
      // environment — so the allowlist is explicit and anything else fails.
      const imports = [...code.matchAll(/^import\s[^;]*?from\s+"([^"]+)"/gm)].map(
        (m) => m[1],
      );
      expect(imports, `${rel} may only import pure siblings`).toEqual(
        imports.filter((i) => i === "@/lib/email/studio-identity" || i === "@/lib/email/preheader" || i === "@/lib/email/subject-reference" || i === "@/lib/waitlist/sms-reconsent-copy"),
      );
      expect(code, `${rel} must not read env`).not.toMatch(/process\.env/);
      expect(code, `${rel} must not reach a provider`).not.toMatch(
        /resend|Resend|fetch\(|sendEmail|transport/,
      );
      expect(code, `${rel} must not touch the filesystem`).not.toMatch(
        /readFileSync|writeFileSync/,
      );
    }
    // The preheader sibling is pure on the same terms: no import of its own.
    const preheaderSrc = readFileSync(join(process.cwd(), "lib/email/preheader.ts"), "utf8");
    expect(preheaderSrc).not.toMatch(/^import\s/m);
    expect(preheaderSrc).not.toMatch(/process\.env|Date\.now|new Date|Math\.random/);
    // So is the subject-reference sibling (the email subject sweep).
    expect(readFileSync(join(process.cwd(), "lib/email/subject-reference.ts"), "utf8")).not.toMatch(/^import\s/m);
    // HON-93 / 0428: the re-consent copy (the email's one neutral line) is pure: no import, no clock, no environment.
    const reconsentCopy = readFileSync(join(process.cwd(), "lib/waitlist/sms-reconsent-copy.ts"), "utf8");
    expect(reconsentCopy).not.toMatch(/^import\s/m);
    expect(reconsentCopy).not.toMatch(/Date\.now|new Date|Math\.random|crypto\.|process\.env/);

  });
});

describe("waitlist recipient proof email", () => {
  const base = {
    studioName: "Willow",
    code: "H4K2QF7P",
    windowMinutes: 20,
    action: "book" as const,
  };

  it("NEVER puts the code in the subject", () => {
    // A subject reaches a locked-screen notification and a shared inbox's
    // preview pane. The recipient is already looking at the page that asked
    // for the code, so the usual bank-style trade buys nothing here.
    const out = buildWaitlistRecipientProofEmail(base);
    expect(out.subject).toBe("Your Willow confirmation code");
    expect(out.subject).not.toContain(base.code);
  });

  it("NEVER carries the invitation URL — that would rejoin the two factors", () => {
    // The single most important assertion in this file. An email holding both
    // the link and the code is one forward away from handing over the entire
    // authority the split exists to divide.
    const out = buildWaitlistRecipientProofEmail(base);
    expect(out.text).not.toContain(URL);
    expect(out.html).not.toContain(URL);
    expect(out.text).not.toMatch(/https?:\/\//);
    expect(out.html).not.toMatch(/href=/);
  });

  it("states the consequence, and distinguishes decline from book", () => {
    // A proof minted for a decline must not read as a booking confirmation.
    const book = buildWaitlistRecipientProofEmail(base);
    const decline = buildWaitlistRecipientProofEmail({
      ...base,
      action: "decline",
    });
    expect(book.text).toContain("book your consultation with Willow");
    expect(decline.text).toContain("turn down the opening at Willow");
    expect(decline.text).not.toContain("book your consultation");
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
    // A proof whose remaining window has already elapsed should read as a
    // vague reassurance, not as "expires in 0 minutes" — which looks broken
    // and invites the recipient to give up rather than request a new code.
    expect(minutesPhrase(0)).toBe("a few minutes");
    expect(minutesPhrase(-5)).toBe("a few minutes");
    expect(minutesPhrase(0.4)).toBe("a few minutes");
    expect(minutesPhrase(Number.NaN)).toBe("a few minutes");
    expect(minutesPhrase(Number.POSITIVE_INFINITY)).toBe("a few minutes");
  });
});
