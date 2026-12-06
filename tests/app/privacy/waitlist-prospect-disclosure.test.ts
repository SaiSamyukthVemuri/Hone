import { describe, expect, it, vi } from "vitest";
import {
  LOCAL_REFUSAL_CODES,
  localRefusal,
} from "@/lib/email/send-refusals";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

function read(rel: string): string {
  return readFileSync(path.resolve(__dirname, "../../../", rel), "utf8");
}

const PRIVACY = read("app/privacy/page.tsx");
const FORM = read("app/book/[slug]/NewClientWaitlistForm.tsx");
const GATE = read("scripts/check-production-env-gates.mjs");

vi.mock("@/lib/booking/new-client-admission", async (orig) => {
  const actual =
    await orig<typeof import("@/lib/booking/new-client-admission")>();
  return {
    ...actual,
    getNewClientAdmissionMode: vi.fn(
      async (studio: { slug: string | null }) =>
        actual.resolveAdmission({
          storedMode: null,
          storedSetAt: null,
          readFailed: false,
          studioSlug: studio.slug,
        }),
    ),
  };
});

vi.mock("@/app/book/[slug]/waitlist-actions", () => ({
  submitNewClientBookingWaitlistAction: async () => ({ ok: true as const }),
}));

const { NewClientWaitlistForm } = await import(
  "@/app/book/[slug]/NewClientWaitlistForm"
);

const waitlistHtml = () =>
  renderToStaticMarkup(
    createElement(NewClientWaitlistForm, {
      slug: "willow-electrolysis",
      studioName: "Willow Electrolysis",
      onContinueAsExistingClient: () => {},
    }),
  );

describe("privacy policy — prospective client / waitlist coverage", () => {
  it("SCOPE names prospective clients as a covered category, alongside the two that existed", () => {
    expect(PRIVACY).toMatch(/<strong>Practitioners<\/strong>/);
    expect(PRIVACY).toMatch(/<strong>Clients<\/strong>/);
    expect(PRIVACY).toMatch(/<strong>Prospective clients<\/strong>/);
  });

  it("says coverage does NOT depend on booking, or on a practitioner entering anything", () => {
    expect(PRIVACY).toMatch(/before becoming a client at all/);
    expect(PRIVACY).toMatch(/whether or not you ever book/);
    expect(PRIVACY).toMatch(
      /whether or not a practitioner has\s+ever entered anything about you/,
    );
  });

  it("has a collection section for information the PROSPECT supplies directly", () => {
    expect(PRIVACY).toMatch(/id="from-prospective-clients"/);
    expect(PRIVACY).toMatch(/From prospective clients directly/);
    expect(PRIVACY).toMatch(/no practitioner\s+enters it/);
    expect(PRIVACY).toMatch(/you do not need an account/);
  });

  it("enumerates exactly what the waitlist form actually collects, and no more", () => {
    expect(PRIVACY).toMatch(/Your name and email address/);
    expect(PRIVACY).toMatch(/Your phone number, which is required so the studio can contact you/);
    expect(PRIVACY).not.toMatch(/phone number, if you choose to give one/);
    expect(PRIVACY).toMatch(
      /Whether you agree to text messages about the waitlist and appointments\s+offered from it/,
    );
    expect(PRIVACY).toMatch(/Which studio&rsquo;s waitlist you joined, and when/);
    expect(PRIVACY).toMatch(
      /Where the studio keeps its waitlist with us, whether you are still\s+waiting, or have been removed/,
    );
  });

  it("names the studio's own record of text-message permission (0208), and no longer calls the list whole", () => {
    expect(PRIVACY).toMatch(
      /We also keep records of text-message permission you gave directly to the\s+studio, including who recorded it, when, the agreed scope, an evidence\s+reference, and the date permission was given if known\./,
    );
    expect(PRIVACY).not.toMatch(/That is the whole list/);
  });

  it("does NOT over-claim: no health data is asked for, and no client record is created", () => {
    expect(PRIVACY).toMatch(/does not ask for health\s+information|does not ask for health information/);
    expect(PRIVACY).toMatch(
      /joining a waitlist does not create a client record, an\s+appointment, or an intake form/,
    );
  });

  it("states the PURPOSE the data is used for", () => {
    expect(PRIVACY).toMatch(
      /Run a studio&rsquo;s new-client waitlist on its behalf, and let that\s+studio contact you about availability/,
    );
  });

  it("states who the entry is shared with, and that it is single-studio", () => {
    expect(PRIVACY).toMatch(/With the studio whose waitlist you joined/);
    expect(PRIVACY).toMatch(/visible only to that studio/);
    expect(PRIVACY).toMatch(/not shared with any other\s+studio/);
  });

  it("distinguishes the two handlings instead of claiming one for everybody", () => {
    expect(PRIVACY).toMatch(
      /<strong>What happens to your request depends on the studio\.<\/strong>/,
    );
    expect(PRIVACY).toMatch(
      /new-client waitlist is either kept with us as a stored\s+record, or not kept by us at all/,
    );
    expect(PRIVACY).toMatch(/Which applies is a setting on the\s+studio, not on you/);
    expect(PRIVACY).toMatch(/Ask the studio, or write to\{" "\}/);
  });

  it("guarantees STORAGE only WHERE the waitlist is kept with us", () => {
    expect(PRIVACY).toMatch(
      /<strong>Where the waitlist is kept with us<\/strong>, your entry is\s+recorded when you submit it/,
    );
    expect(PRIVACY).toMatch(/<strong>Your entry is stored either way\.<\/strong>/);
    expect(PRIVACY).toMatch(
      /A\s+notification that never arrives does not mean your request was not\s+recorded/,
    );
    const scope = PRIVACY.indexOf("<strong>Where the waitlist is kept with us</strong>");
    const guarantee = PRIVACY.indexOf("<strong>Your entry is stored either way.</strong>");
    expect(scope).toBeGreaterThan(-1);
    expect(guarantee).toBeGreaterThan(scope);
    expect(PRIVACY.slice(scope, guarantee)).not.toContain("</P>");
  });

  it("states the legacy path truthfully: no record, and no false success", () => {
    expect(PRIVACY).toMatch(
      /<strong>Where it is not kept with us<\/strong>, we keep no waitlist\s+entry for you at all/,
    );
    expect(PRIVACY).toMatch(
      /that message is the request itself\s+rather than a notification about a record on our side/,
    );
  });

  it("splits DEFINITE failure from an UNCERTAIN outcome, as the code does", () => {
    expect(PRIVACY).toMatch(
      /If we know the request was not sent\s+&mdash; for example because there is no studio email address available,\s+or because the send cannot be started or is refused &mdash; we tell you\s+the request did not go through/,
    );
    expect(PRIVACY).toMatch(
      /If the outcome is uncertain instead,\s+meaning we tried and could not establish what happened, we tell you we\s+could not confirm your request, and ask you to contact the studio\s+before trying again/,
    );
    expect(PRIVACY).toMatch(/We do not describe an uncertain outcome as a\s+failure/);
    expect(PRIVACY).toMatch(/in neither case do we tell you that\s+you joined/);
    const waitlist = PRIVACY.slice(
      PRIVACY.indexOf("<strong>With the studio whose waitlist you joined.</strong>"),
      PRIVACY.indexOf("<strong>In connection with a business transfer</strong>"),
    );
    expect(waitlist.length).toBeGreaterThan(500);
    for (const internal of [
      "SUBMIT_FAILED", "SUBMIT_UNCONFIRMED", "message id", "message ID",
      "idempotency", "Resend", "ambiguous", "provider",
    ]) {
      expect(waitlist, `waitlist copy must not expose "${internal}"`).not.toContain(internal);
    }
    expect(PRIVACY).toContain("Resend (transactional email delivery)");
  });

  it("NEGATIVE CONTROL: 'not accepted' may never be reported as definite failure", () => {
    for (const banned of [
      /\bIf the message is not accepted\b/i,
      /\bif (?:it|the message|the email) is not accepted\b/i,
      /\bnot accepted, we tell you\b/i,
      /\bevery (?:message|send|attempt|request)[^.]{0,40}not accepted\b/i,
      /\banything not accepted\b/i,
    ]) {
      expect(PRIVACY, `must not collapse the uncertain branch: ${banned}`).not.toMatch(banned);
    }
  });

  it("ANTI-VACUITY: the runtime really does return two different results", () => {
    const action = read("app/book/[slug]/waitlist-actions.ts");
    const lib = read("lib/booking/new-client-waitlist.ts");
    expect(action).toMatch(
      /if \(studioSend\.status === "ambiguous"\)[\s\S]{0,260}return \{ ok: false, error: NEW_CLIENT_WAITLIST_SUBMIT_UNCONFIRMED \};/,
    );
    expect(action).toMatch(
      /if \(studioSend\.status !== "accepted"\)[\s\S]{0,320}return \{ ok: false, error: NEW_CLIENT_WAITLIST_SUBMIT_FAILED \};/,
    );
    expect(action).toMatch(
      /new_client_waitlist_no_studio_recipient[\s\S]{0,200}NEW_CLIENT_WAITLIST_SUBMIT_FAILED/,
    );
    const sender = read("lib/email/new-client-waitlist-send.ts");
    expect(sender).toMatch(/return localRefusal\("not_configured"\);/);
    expect(sender).toMatch(/\| \{ status: "rejected";/);
    expect(sender).toMatch(/return localRefusal\("invalid_recipient"\);/);
    expect(sender).toMatch(/return localRefusal\("missing_tenant_scope"\);/);
    for (const code of LOCAL_REFUSAL_CODES) {
      expect(localRefusal(code).status, code).toBe("rejected");
      expect(localRefusal(code).status, code).not.toBe("ambiguous");
      expect(localRefusal(code).status, code).not.toBe("accepted");
    }
    const failed = lib.match(/NEW_CLIENT_WAITLIST_SUBMIT_FAILED =\s*\n\s*"([^"]+)"/)?.[1];
    const unconfirmed = lib.match(/NEW_CLIENT_WAITLIST_SUBMIT_UNCONFIRMED =\s*\n\s*"([^"]+)"/)?.[1];
    expect(failed).toBeTruthy();
    expect(unconfirmed).toBeTruthy();
    expect(failed).not.toBe(unconfirmed);
    expect(failed as string).toMatch(/couldn.t record/i);
    expect(unconfirmed as string).toMatch(/couldn.t confirm/i);
    expect(unconfirmed as string).toMatch(/contact the studio/i);
  });

  it("distinguishes accepted-for-sending from delivered, in plain language", () => {
    expect(PRIVACY).toMatch(/Instead we <strong>attempt to send<\/strong> your/);
    expect(PRIVACY).toMatch(
      /our email service accepted the message for sending; that\s+is not the same as the studio receiving it/,
    );
    expect(PRIVACY).toMatch(/we cannot promise it\s+arrives/);
    expect(PRIVACY).toMatch(/We cannot promise it\s+arrived, and we cannot tell you that any such copy exists/);
    expect(PRIVACY).toMatch(
      /we will not claim to delete a record we\s+never held/,
    );
  });

  it("NEGATIVE CONTROL: WAIT-01 success may never imply persistence anywhere", () => {
    expect(PRIVACY).not.toMatch(/your details are held by the studio/i);
    expect(PRIVACY).not.toMatch(/in the\s+studio&rsquo;s mailbox/i);
    for (const banned of [
      /\bthe email persists\b/i,
      /\bpersists in the studio\b/i,
      /\bthe studio (?:holds|retains|keeps|has) your (?:request|details|information)\b/i,
      /\bis (?:held|retained|stored) by the studio\b/i,
      /\ba copy (?:remains|exists|is kept) in the studio\b/i,
      /\bthe studio(?:&rsquo;s|'s)? mailbox (?:holds|keeps|retains)\b/i,
    ]) {
      expect(PRIVACY, `must not assert studio-side persistence: ${banned}`).not.toMatch(banned);
    }
    expect(PRIVACY).toMatch(/copies of it may remain in/);
    expect(PRIVACY).toMatch(/the studio may keep it under its own\s+practices/);
  });

  it("ANTI-VACUITY: provider acceptance really is all the code knows", () => {
    const action = read("app/book/[slug]/waitlist-actions.ts");
    expect(action).toMatch(/if \(studioSend\.status !== "accepted"\)/);
    expect(action).toMatch(
      /"Accepted" means the Resend API accepted the request AND returned an id for\s*\n\/\/ it\. It does NOT mean inbox delivery/,
    );
    const legacy = action.slice(
      action.indexOf("async function submitViaStudioNotification"),
      action.indexOf("export async function submitNewClientBookingWaitlistAction"),
    );
    expect(legacy.length).toBeGreaterThan(0);
    expect(legacy).not.toMatch(/\.rpc\(/);
    expect(legacy).not.toMatch(/join_new_client_waitlist/);
  });

  it("NEGATIVE CONTROL: the unconditional storage claim cannot come back", () => {
    expect(PRIVACY).not.toMatch(/we store it for that studio/i);
    for (const banned of [
      /\bwe (?:always |will )?store (?:it|them|your entry|your request|every|all)\b/i,
      /\bevery (?:waitlist )?(?:request|entry|submission) is (?:stored|recorded|kept)\b/i,
      /\ball waitlist (?:requests|entries|submissions) are (?:stored|recorded|kept)\b/i,
      /\bwe keep a record of every\b/i,
      /\bis stored regardless\b/i,
    ]) {
      expect(PRIVACY, `must not claim universal storage: ${banned}`).not.toMatch(banned);
    }
  });

  it("NEGATIVE CONTROL: the scoped guarantee exists ONCE, and only in its own scope", () => {
    const guarantee = "Your entry is stored either way.";
    const hits = [...PRIVACY.matchAll(/Your entry is stored either way\./g)];
    expect(hits, `expected exactly one "${guarantee}"`).toHaveLength(1);

    const at = hits[0].index as number;
    const scope = PRIVACY.lastIndexOf(
      "<strong>Where the waitlist is kept with us</strong>",
      at,
    );
    expect(scope, "the guarantee must follow its scoping clause").toBeGreaterThan(-1);
    expect(PRIVACY.slice(scope, at)).not.toContain("</P>");
  });

  it("ANTI-VACUITY: the code really does have two commit points, and ships on the legacy one", () => {
    const action = read("app/book/[slug]/waitlist-actions.ts");
    expect(action).not.toMatch(/isNewClientWaitlistDurableEnabled\s*\(/);
    expect(action).toMatch(
      /new_client_waitlist_no_studio_recipient[\s\S]{0,200}NEW_CLIENT_WAITLIST_SUBMIT_FAILED/,
    );
    const lib = read("lib/booking/new-client-waitlist.ts");
    expect(lib).toMatch(/DEFAULT OFF/);
    expect(lib).toMatch(/return slugIsListed\(NEW_CLIENT_WAITLIST_DURABLE_SLUGS_ENV, studioSlug\)/);
  });

  it("does NOT guarantee email delivery — notification is attempted, not promised", () => {
    expect(PRIVACY).toMatch(/We also try to notify that studio by email/);
    expect(PRIVACY).toMatch(/to send you an\s+acknowledgement that you joined/);
    expect(PRIVACY).toMatch(/<strong>attempted, not guaranteed<\/strong>/);
    expect(PRIVACY).toMatch(/a message can fail to\s+send\s+or fail to arrive/);
    expect(PRIVACY).toMatch(/a studio may have no email address set up to\s+receive one/);
  });

  it("NEGATIVE CONTROL: the categorical delivery claims cannot come back", () => {
    expect(PRIVACY).not.toMatch(/is emailed to that studio/i);
    expect(PRIVACY).not.toMatch(/We also email you an acknowledgement/i);
    for (const banned of [
      /\bwe (?:will |always )?email you\b/i,
      /\bwe (?:will |always )?email the studio\b/i,
      /\bwe (?:will |always )?email that studio\b/i,
      /\byou will receive an (?:email|acknowledgement)\b/i,
      /\bthe studio will receive\b/i,
      /\bis (?:emailed|sent) to the studio\b/i,
      /\bguarantee\w* (?:delivery|that .{0,40}email)\b/i,
    ]) {
      expect(PRIVACY, `must not promise delivery: ${banned}`).not.toMatch(banned);
    }
  });

  it("ANTI-VACUITY: the code really does treat delivery as best effort", () => {
    const action = read("app/book/[slug]/waitlist-actions.ts");
    expect(action).toMatch(
      /if \(commandResult === "already_waiting"\)[\s\S]{0,400}?return \{ ok: true \};/,
    );
    expect(action).toMatch(/new_client_waitlist_no_studio_recipient/);
    expect(action).toMatch(/new_client_waitlist_client_email_threw/);
  });

  it("does not imply a waitlist join creates an appointment or client record", () => {
    expect(PRIVACY).toMatch(
      /Under either handling, joining a waitlist does not create an\s+appointment, a client record, or an intake form for you/,
    );
  });

  it("keeps the collection surface's truthful 'contact you about availability' wording", () => {
    expect(FORM).toContain("contact you about availability");
    expect(FORM).not.toMatch(/\bwe (?:will |always )?email you\b/i);
  });

  it("gives a prospect a removal / access route that does not need an account", () => {
    expect(PRIVACY).toMatch(/If you joined a studio&rsquo;s new-client waitlist<\/strong>/);
    expect(PRIVACY).toMatch(/contact the studio/);
    expect(PRIVACY).toMatch(/privacy@hone\.care/);
    expect(PRIVACY).toMatch(/You do not need\s+an account with us to make either request/);
  });

  it("describes waitlist retention TRUTHFULLY and invents no statutory period", () => {
    expect(PRIVACY).toMatch(
      /A <strong>stored new-client waitlist entry<\/strong> &mdash; one held for\s+a studio whose waitlist is kept with us, as section 6 describes &mdash;\s+is kept for as long as the studio keeps it/,
    );
    expect(PRIVACY).toMatch(/marked as removed and retained/);
    expect(PRIVACY).toMatch(/We do not\s+currently run an automatic timed purge of waitlist entries/);
    expect(PRIVACY).toMatch(/we do\s+not claim any fixed retention period for them/);
  });

  it("says what is retained where NO entry of ours exists — hedged, not asserted", () => {
    expect(PRIVACY).toMatch(
      /Where a studio&rsquo;s waitlist is <strong>not<\/strong> kept with us,\s+we keep no waitlist entry for you, so there is nothing on our side to\s+retain and nothing for us to delete/,
    );
    expect(PRIVACY).toMatch(/We attempt to send your request to\s+the studio by email/);
    expect(PRIVACY).toMatch(
      /copies of it may remain in\s+the studio&rsquo;s systems and in the email systems that carried it/,
    );
    expect(PRIVACY).toMatch(/under their retention practices rather than ours/);
  });

  it("promises only the CURRENT handling, never a historical reconstruction", () => {
    expect(PRIVACY).toMatch(
      /we can tell you how that\s+studio&rsquo;s waitlist is handled <strong>now<\/strong>/,
    );
    expect(PRIVACY).toMatch(
      /We do not\s+record, for each request, which handling was in force when it was made/,
    );
    expect(PRIVACY).toMatch(
      /for an earlier request we may not be able to establish\s+afterwards which of the two applied/,
    );
    expect(PRIVACY).toMatch(
      /Where we hold a\s+waitlist entry for you we can find it and act on it/,
    );
    expect(PRIVACY).toMatch(
      /we may not be able to tell\s+you afterwards which handling applied or whether the message reached the\s+studio/,
    );
  });

  it("NEGATIVE CONTROL: no unconditional promise to identify a past handling", () => {
    for (const banned of [
      /\bwe will tell you which handling\b/i,
      /\bwe (?:will|can) tell you which of the two handlings\b(?![\s\S]{0,40}now)/i,
      /\bwe will assist and tell you\b/i,
      /\bwe can always tell you\b/i,
      /\bwe (?:will|can) determine which handling applied\b/i,
      /\bwe keep a record of which handling\b/i,
    ]) {
      expect(PRIVACY, `must not promise historical reconstruction: ${banned}`).not.toMatch(banned);
    }
  });

  it("ANTI-VACUITY: nothing in the architecture records the handling per request", () => {
    const action = read("app/book/[slug]/waitlist-actions.ts");
    const lib = read("lib/booking/new-client-waitlist.ts");
    const migration = read("supabase/migrations/0185_new_client_waitlist_entries.sql");

    expect(lib).toMatch(/return parseWaitlistSlugs\(process\.env\[envVar\]\)\.has\(slug\)/);
    expect(lib).toMatch(/UNCACHED/);

    expect(action).toMatch(/rpc\("join_new_client_waitlist_with_phone_and_sms_answer", \{/);
    const call = action.slice(action.indexOf('rpc("join_new_client_waitlist_with_phone_and_sms_answer"'));
    const args = call.slice(0, call.indexOf("}"));
    for (const forbidden of ["handling", "mode", "commit_point", "durable"]) {
      expect(args.toLowerCase(), `rpc args must not carry ${forbidden}`).not.toContain(forbidden);
    }
    const table = migration.slice(
      migration.indexOf("create table if not exists public.new_client_waitlist_entries"),
    );
    const columns = table
      .slice(0, table.indexOf(");"))
      .split("\n")
      .map((line) => line.replace(/--.*$/, ""))
      .join("\n")
      .toLowerCase();
    expect(columns).toContain("status text not null default 'waiting'");
    for (const forbidden of ["handling", "commit_point", "durable", "wait_01", "wait01"]) {
      expect(columns, `table must not carry ${forbidden}`).not.toContain(forbidden);
    }
  });

  it("invents no new statutory retention number anywhere", () => {
    const years = [...PRIVACY.matchAll(/(\d+)\s*years?/gi)].map((m) => m[0]);
    expect(years).toEqual(["7 years"]);
  });
});

describe("policy dates — the section 13 rule is stated, not invented", () => {
  it("keeps the 30-day account-holder notice promise verbatim", () => {
    expect(PRIVACY).toMatch(
      /Material changes will be\s+communicated via email to account holders at least 30 days before\s+taking effect/,
    );
  });

  it("explains what the two header dates mean, so a revision is not read as retroactive", () => {
    expect(PRIVACY).toMatch(/<strong>Effective date<\/strong> is when this policy took effect/);
    expect(PRIVACY).toMatch(/<strong>Last updated<\/strong> is when its text was last revised/);
    expect(PRIVACY).toMatch(/We\s+do not apply a revision retroactively/);
  });

  it("carries the effective date in ONE named constant, so the operator edits one line", () => {
    expect(PRIVACY).toMatch(/const EFFECTIVE_DATE = "[^"]+";/);
    expect(PRIVACY).toMatch(/const LAST_UPDATED = "[^"]+";/);
    expect(PRIVACY).toMatch(/effectiveDate=\{EFFECTIVE_DATE\}/);
    expect(PRIVACY).toMatch(/lastUpdated=\{LAST_UPDATED\}/);
  });

  it("records that the effective date is an operator/legal decision, not a repository one", () => {
    expect(PRIVACY).toMatch(/notice date \+ 30 days/);
    expect(PRIVACY).toMatch(/THIS CONSTANT IS THE ONE PLACE THAT CHANGES/);
  });

  it("the revision moved lastUpdated forward without back-dating the text", () => {
    const effective = PRIVACY.match(/const EFFECTIVE_DATE = "([^"]+)";/)?.[1];
    const lastUpdated = PRIVACY.match(/const LAST_UPDATED = "([^"]+)";/)?.[1];
    expect(effective).toBeTruthy();
    expect(lastUpdated).toBeTruthy();
    expect(Date.parse(lastUpdated as string)).toBeGreaterThan(
      Date.parse(effective as string),
    );
  });
});

describe("public waitlist form — notice at the point of collection", () => {
  const html = waitlistHtml();

  it("names WHO handles it, WHAT is collected, and WHY", () => {
    expect(html).toContain("Willow Electrolysis and Hone use");
    expect(html).toContain("the name, email and phone number you enter here");
    expect(html).toContain("and whether you agreed to text messages");
    expect(html).toContain("to manage this waitlist and contact you about availability");
  });

  it("does not promise storage the studio's commit point may not provide", () => {
    expect(html).not.toMatch(/\bHone will store\b/i);
    expect(html).not.toMatch(/\b(?:we|Hone) (?:will |always )?(?:store|keep|save|record)s? (?:it|your|the name)\b/i);
    expect(FORM).not.toMatch(/isNewClientWaitlistDurableEnabled/);
    expect(FORM).not.toMatch(/process\.env/);
    expect(FORM).not.toMatch(/NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS/);
    expect(FORM).toMatch(
      /export function NewClientWaitlistForm\(\{\s*slug,\s*studioName,\s*onContinueAsExistingClient,\s*\}: \{\s*slug: string;\s*studioName: string;\s*onContinueAsExistingClient: \(\) => void;\s*\}\)/,
    );
  });

  it("the e2e locator for this notice still matches what the form renders", () => {
    const spec = read("e2e/new-client-waitlist.spec.ts");
    const source = spec.match(
      /const collectionNotice = page\.getByText\(\s*\/([^\n]*?)\/([a-z]*),?\s*\)/,
    );
    expect(source, "e2e spec must still locate the notice by text regex").toBeTruthy();
    const [, pattern, flags] = source as RegExpMatchArray;
    expect(html).toMatch(new RegExp(pattern, flags));
  });

  it("links to the privacy policy from the collection surface itself", () => {
    expect(html).toMatch(/<a[^>]*href="\/privacy"[^>]*>/);
    expect(html).toMatch(/Privacy Policy<\/a>/);
  });

  it("is NOT hidden, collapsed, or visually suppressed", () => {
    const at = html.indexOf("Willow Electrolysis and Hone use");
    const notice = html.slice(html.lastIndexOf("<p", at));
    expect(notice).toContain("text-[13px]");
    expect(notice).not.toMatch(/<details|hidden|sr-only|display:\s*none|opacity:\s*0|font-size:\s*(?:[0-9]|10|11)px/);
    expect(notice).toMatch(/underline/);
  });

  it("sits WITH the submit control, not in a footer far from it", () => {
    const cta = html.indexOf("Join waitlist");
    const notice = html.indexOf("Willow Electrolysis and Hone use");
    expect(cta).toBeGreaterThan(-1);
    expect(notice).toBeGreaterThan(cta);
    expect(html.slice(cta, notice)).not.toContain("</form>");
  });

  it("adds NO consent checkbox — this collection is not separable from the request", () => {
    const inputs = [...html.matchAll(/<input[^>]*>/g)].map((m) => m[0]);
    const radios = inputs.filter((input) => input.includes('type="radio"'));
    expect(inputs.filter((input) => !radios.includes(input))).toHaveLength(3);
    expect(radios).toHaveLength(2);
    for (const radio of radios) {
      expect(radio).toContain('name="sms_consent_answer"');
      expect(radio).not.toMatch(/\bchecked\b/);
    }
    expect(html).not.toContain('type="checkbox"');
  });

  it("keeps the existing copy discipline: no capacity, queue or position signal", () => {
    const lower = html.toLowerCase();
    for (const forbidden of [
      "utilization", "utilisation", "capacity", "queue", "position",
      "conversion", "%", "critical", "fully booked",
    ]) {
      expect(lower, `notice must not introduce "${forbidden}"`).not.toContain(forbidden);
    }
  });

  it("the CONFIRMATION panel is untouched — it carries no new outcome-bearing copy", () => {
    expect(FORM).toMatch(/NewClientWaitlistJoinedPanel\(\{ studioName \}: \{ studioName: string \}\)/);
    expect(FORM).not.toMatch(/JoinedPanel[\s\S]{0,400}COLLECTION_NOTICE/);
  });
});
describe("the Stage-B contract is stated verbatim where operators read it", () => {
  const CONTRACT = {
    role: "Gate 4 is report-only.",
    failure:
      "It does not fail the build solely because of\n *      NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS.",
    existence:
      "The report does not prove a configured entry names an existing studio.",
    activation: "The report does not prove that a studio is activated.",
    runtime: "Runtime exact-membership is the activation control.",
    wildcard:
      "Configured values are literal; there is no wildcard or global-enable\n *      interpretation.",
    dark:
      "An empty normalized durable allowlist leaves every studio on the\n *      non-durable path.",
    skip:
      "The production-only configuration report is skipped outside production,\n *      while runtime membership still applies.",
    admission:
      "Naming a studio in NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS activates\n *      nothing unless that studio is also named in\n *      NEW_CLIENT_WAITLIST_STUDIO_SLUGS.",
  } as const;

  it("the gate script is still the single place they are authored", () => {
    const gate = read("scripts/check-production-env-gates.mjs");
    expect(gate).toContain("GATE 4 CONTRACT");
    for (const [name, sentence] of Object.entries(CONTRACT)) {
      expect(gate, `contract sentence missing: ${name}`).toContain(sentence);
    }
  });

  it("the runtime module repeats the three an implementer needs", () => {
    const lib = read("lib/booking/new-client-waitlist.ts");
    expect(lib).toContain(CONTRACT.role);
    expect(lib).toContain(
      "It does not fail the\n * build solely because of NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS.",
    );
    expect(lib).toContain(CONTRACT.runtime);
    expect(lib).toContain(
      "Naming a studio in NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS\n * activates nothing unless that studio is also named in\n * NEW_CLIENT_WAITLIST_STUDIO_SLUGS",
    );
  });

  it("the deployment guide repeats the four an operator needs", () => {
    const doc = read("docs/10_DEPLOYMENT_AND_ENV.md");
    expect(doc).toContain(CONTRACT.role);
    expect(doc).toContain(
      "It does not fail the build solely because of `NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS`.",
    );
    expect(doc).toContain(CONTRACT.runtime);
    expect(doc).toContain(
      "The production-only configuration report is skipped outside production, while runtime membership still applies.",
    );
    expect(doc).toContain(
      "Naming a studio in `NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS` activates nothing unless that studio is also named in `NEW_CLIENT_WAITLIST_STUDIO_SLUGS`.",
    );
  });

  it("the risk register repeats the three a reviewer needs", () => {
    const risks = read("docs/03_SECURITY_AND_PRIVACY.md");
    expect(risks).toContain(CONTRACT.existence);
    expect(risks).toContain(CONTRACT.activation);
    expect(risks).toContain(CONTRACT.runtime);
  });

  it("the SKIP path states both halves, and denies neither", () => {
    const gate = read("scripts/check-production-env-gates.mjs");
    expect(gate).toContain(
      "the production-only durable-waitlist ` +\n        `configuration report does not run for this build. Runtime exact-membership ` +\n        `remains the activation control.",
    );
    expect(gate).not.toContain("has no check here or anywhere");
    expect(read("lib/booking/new-client-waitlist.ts")).toContain(
      "return slugIsListed(NEW_CLIENT_WAITLIST_DURABLE_SLUGS_ENV, studioSlug);",
    );
  });
});

describe("the activation guard rests on the disclosure above", () => {
  it("the Stage-A blanket prohibition is gone", () => {
    expect(GATE).not.toMatch(/stage-a-durable-waitlist-env/);
    expect(GATE).toMatch(/stage-b-durable-waitlist-env/);
  });

  it("the gate cites the disclosure it depends on, by path", () => {
    expect(GATE).toContain("app/privacy/page.tsx");
    expect(GATE).toContain("tests/app/privacy/waitlist-prospect-disclosure.test.ts");
  });

  it("activation still requires an explicit per-studio name in production", () => {
    expect(GATE).toContain("NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS");
    expect(GATE).toMatch(/MODERN_WRITER_SLUG_RE/);
    expect(GATE).not.toMatch(/SKIP_WAITLIST|WAITLIST_BYPASS|ALLOW_DURABLE|FORCE_DURABLE/i);
    expect(GATE.toLowerCase()).not.toContain("willow");
  });
});
