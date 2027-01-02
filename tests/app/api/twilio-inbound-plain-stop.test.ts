import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { pagedSource } from "@/tests/lib/sms/helpers/postgrest-pages";
import { APPOINTMENT_SMS_HELP_REPLY } from "@/lib/sms/appointment-sms-copy";
import {
  build24hReminderSms,
  build2hReminderSms,
  buildBookingConfirmationSms,
  buildWaitlistInvitationSms,
  buildWaitlistJoinAckSms,
} from "@/lib/sms/templates";

type Row = { id: string; studio_id: string; phone: string; sms_opted_out_at: string | null };
const h = {
  clients: [] as Row[],
  prospects: [] as Row[],
  clientUpdates: [] as Array<{ id: string; values: Record<string, unknown> }>,
  suppressed: [] as string[][],
  audits: [] as Array<{ action: string; entity_id: string; metadata: Record<string, unknown> }>,
  failClientUpdate: false,
  failProspectSuppress: false,
};
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from(table: string) {
      if (table === "audit_logs") {
        return {
          insert(rows: typeof h.audits) {
            h.audits.push(...rows);
            return Promise.resolve({ error: null });
          },
        };
      }
      return {
        select: () => pagedSource(() => h.clients).query(),
        update: (values: Record<string, unknown>) => ({
          eq: (_c: string, id: string) => ({
            is: () => {
              if (h.failClientUpdate) return Promise.resolve({ error: { code: "XX", message: "boom" } });
              h.clientUpdates.push({ id, values });
              return Promise.resolve({ error: null });
            },
          }),
        }),
      };
    },
    rpc(fn: string, args?: Record<string, unknown>) {
      if (fn === "waitlist_prospect_suppression_candidates") return pagedSource(() => h.prospects).query();
      if (h.failProspectSuppress) return Promise.resolve({ data: null, error: { code: "YY", message: "boom" } });
      const ids = args?.p_entry_ids as string[];
      h.suppressed.push(ids);
      return Promise.resolve({ data: ids.map((id) => ({ stamped_id: id })), error: null });
    },
  }),
}));
const { isFreeTextOptOut } = await import("@/lib/sms/plain-stop");
const { POST } = await import("@/app/api/twilio/inbound-sms/route");

const URL_ = "https://hone.care/api/twilio/inbound-sms";
const TOKEN = "token";
function say(text: string, signedText = text) {
  const form = (Body: string): Record<string, string> => ({ Body, From: "+16475551234", MessageSid: "SM1", To: "+15550001111" });
  const signed = form(signedText);
  const payload = URL_ + Object.keys(signed).sort().map((k) => k + signed[k]).join("");
  return POST(
    new Request(URL_, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-twilio-signature": createHmac("sha1", TOKEN).update(payload).digest("base64"),
      },
      body: new URLSearchParams(form(text)).toString(),
    }),
  );
}
beforeEach(() => {
  process.env.TWILIO_AUTH_TOKEN = TOKEN;
  delete process.env.TWILIO_WEBHOOK_BASE_URL;
  h.clients = [{ id: "c1", studio_id: "s1", phone: "647-555-1234", sms_opted_out_at: null }];
  h.prospects = [{ id: "e1", studio_id: "s2", phone: "+16475551234", sms_opted_out_at: null }];
  h.clientUpdates = [];
  h.suppressed = [];
  h.audits = [];
  h.failClientUpdate = false;
  h.failProspectSuppress = false;
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

const OPTS_OUT = [
  "Hi, could you please not text me anymore",
  "Please don't text. Email is fine.",
  "wrong person. dont text again",
  "Please do not message anymore",
  "Please take my number off your system",
  "take this number out of your database",
  "Would you mind not texting me anymore?",
  "Could you please not text me",
  "You have the wrong number please stop",
  "STOP - wrong person",
  "wrong number stop",
  "No I don't\nStop",
  "I never signed up\nStop texting me",
  "I don't want texts\nplease stop",
  "I don't want\nany more texts",
  "Hi\r\nStop",
  "Don't cancel my appointment but stop texting me",
  "I don't want to cancel my visit just stop the texts",
  "Did you cancel my visit? I said stop texting me",
  "The bus stop is closed please stop texting me",
  "Stop texting me and send reminders by email",
  "Stop sending me reminders by email or text",
  "Stop texting me right now",
  "Stop texting me until further notice",
  "Don't text me until I say so",
  "Please stop texting me at night, actually stop texting me",
  "Please stop texting me, email appointment reminders are fine",
  "Stop texting me. E-mail reminders are fine",
  "Stop texting me, reminders are fine by email",
  "No more texts please, emailed reminders are ok",
  "You don't remove me from your list",
  "Why don't you remove me from your list",
  "I don't want these, remove me from your list",
  "Je ne veux plus de textos, désabonnez-moi",
  "please stop texting me",
  "Please stop texting me",
  "PLEASE STOP TEXTING ME!!!",
  "  please   stop\ntexting me  ",
  "Hi, can you please stop texting me? Thank you",
  "I already told you to stop texting me",
  "Stop texting me I have a meeting",
  "I can't get you to stop texting me",
  "Why won't you stop texting me",
  "stop texting",
  "stop texting me",
  "quit texting me",
  "stop messaging me",
  "stop contacting me",
  "please stop sending me messages",
  "stop sending me these",
  "Stop sending me appointment reminders",
  "Stop all messages",
  "stop the texts",
  "stop my reminders please",
  "stop calling and texting me",
  "how do I stop these texts",
  "I want to stop receiving texts",
  "stop text messages",
  "cancel these texts",
  "stop spamming me",
  "please stop texting me, email is fine",
  "stop texting me, email reminders are fine",
  "Stop.",
  "STOP!",
  "stop \u{1F64F}",
  "STOP STOP STOP",
  "please stop",
  "stop please",
  "Please stop, thank you",
  "can you please stop",
  "I said stop!",
  "Please stop. You have the wrong person",
  "Don't! Stop texting me",
  "stop it",
  "Stop all",
  "Don't text me",
  "Don\u2019t text me. Thanks",
  "DONT TEXT ME",
  "do not text me again.",
  "please do not text me anymore",
  "Don't text me at this number",
  "never text me again",
  "I asked you not to text me",
  "I don't want these texts",
  "I don't want to receive any more text messages",
  "I do not want to be texted",
  "I don\u2019t want you to text me",
  "no more texts",
  "No more texts please",
  "no more messages!",
  "No texts please",
  "unsubscribe me",
  "Unsubscribe.",
  "please unsubscribe",
  "How do I unsubscribe?",
  "opt out",
  "Opt me out",
  "I want to opt out",
  "I'd like to opt out of text messages",
  "remove me",
  "Remove me from your list",
  "take me off this texting list please",
  "delete my number",
  "Arr\u00eat",
  "arret",
  "arr\u00eatez svp",
  "Arre\u0302tez de m\u2019envoyer des textos",
  "arr\u00eatez de me texter",
  "Arr\u00eatez les messages s'il vous pla\u00eet",
  "Ne m'envoyez plus de messages",
  "ne me textez plus",
  "Je ne veux plus recevoir de textos",
  "Je ne veux plus de vos messages",
  "plus de textos svp",
  "Please don't send me any more messages",
  "dont send me reminders",
  "Please stop sending me reminder texts",
  "please stop w the texts",
  "Please stop all communication",
  "stop text me",
  "Cancel text reminders",
  "turn off text notifications",
  "Please remove me from text messages",
  "remove this number",
  "I don't consent to these texts",
  "I revoke my consent",
  "revoke",
  "optout",
  "Leave me alone",
  "arr\u00eatez d'envoyer des textos",
  "Je ne souhaite plus recevoir de messages",
  "D\u00e9sinscription",
  "D\u00e9sabonnez-moi",
  "d\u00e9sabonner",
];

const SENT_BY_HONE = (() => {
  const startsAt = new Date("2027-01-05T19:00:00.000Z");
  const common = { studioName: "Studio", startsAt, timezone: "America/Toronto", intakeUrl: "https://hone.care/i/x", manageUrl: "https://hone.care/m/x" };
  return [
    buildBookingConfirmationSms(common),
    build24hReminderSms(common),
    build2hReminderSms(common),
    buildWaitlistInvitationSms({ studioName: "Studio", invitationUrl: "https://hone.care/w/x", expiresAtLabel: "January 6 at 2:00 PM EST" }),
    buildWaitlistJoinAckSms({ studioName: "Studio" }),
    APPOINTMENT_SMS_HELP_REPLY,
  ];
})();

const KEEPS_TEXTS = [
  "I never said 'could you please not text me'",
  "I didn't ask 'would you mind not texting me'",
  "I'm driving, will stop texting",
  "Driving so will stop texting",
  "gotta stop texting, see you at 3",
  "Did you remove my number?",
  "Did you take my number off your system?",
  "Take my number off the waitlist",
  "Please don't text and drive",
  "Please don't text before 9am",
  "Would you mind not texting me so early",
  "You have the wrong number on file",
  "stop - I mean start",
  "Don't text me - before 9am",
  "stop texting me at night",
  "I told you don't stop the reminders",
  "Please don't\nstop texting me",
  "Do not\r\nunsubscribe me",
  "I don\u2019t want you to\nstop the reminders",
  "Can you stop sending the reminders by email and text me instead",
  "Stop sending me appointment reminders by email",
  "No more reminders by email please",
  "I don't want notifications via e-mail",
  "Stop messaging me by email",
  "Stop texting me until Monday",
  "Please stop texting me at night",
  "Please stop sending reminders before 9am",
  "No more texts during work please",
  "Stop texting me so late",
  "Please don't remove me from your list",
  "Do not delete my number",
  "Don't take me off your list",
  "I don't want you to remove me from your list",
  "I don't want to be removed from your list",
  "I didn't ask you to delete my number",
  "Please don't turn off my reminders",
  "Don't revoke my consent",
  "Ne me désabonnez pas",
  "Je ne veux pas me désabonner",
  "Ne cessez pas les messages",
  "Stop messages by email, reminders are fine",
  "No more texts about sales please, appointment reminders are fine",
  "I'll stop by at 3",
  "can you stop by",
  "can you stop by?",
  "please stop by at 3",
  "stop by the front desk",
  "I will stop in at 3",
  "I can stop by and text you when I'm there",
  "I'm at the bus stop text me when you're ready",
  "one more stop!",
  "bus stop",
  "can you stop the 2pm appointment",
  "is it ok to stop the cream before?",
  "Should I stop using retinol before my visit?",
  "can I stop?",
  "please cancel my appointment",
  "Can I cancel tomorrow?",
  "cancel my 3pm please",
  "I need to cancel, sorry",
  "I want to cancel and rebook",
  "cancel my appointment and text me a new time",
  "can you cancel the appointment and text me",
  "Can you cancel my appointment text",
  "stop my appointment and text me a new time",
  "I revoke my consent for the photos",
  "in the end texts are easier",
  "At the end text me",
  "I won't stop texting you lol",
  "I can't stop texting about how great it was",
  "I don't like texting, call me",
  "I'm not getting reminders",
  "I stopped getting texts",
  "You stopped texting me",
  "don't forget to text me",
  "How do I stop the redness",
  "I want to stop treatment",
  "arr\u00eater mes rendez-vous",
  "don't stop texting me",
  "Please don\u2019t stop",
  "never stop sending reminders",
  "I don't want you to stop texting me",
  "I didn't ask you to stop texting me",
  "did you stop texting me?",
  "Why did you guys stop sending reminders?",
  "no more texts about parking, but reminders are fine",
  "text me later",
  "I don't text much",
  "you don't text me anymore",
  "don't text me until 5",
  "Please don't text me before 9am, I'm asleep",
  "I got no more texts after Monday",
  "I didn't get any texts",
  "I don't want to miss your texts",
  "No texts yet",
  "I did not mean to unsubscribe",
  "please don't unsubscribe me",
  "unsubscribe me from the newsletter emails",
  "stop sending me emails",
  "can I opt out of the numbing cream",
  "remove me from the 2pm slot",
  "remove me from the waitlist",
  "take me off Tuesday and put me on Friday",
  "the appointment will end at 4?",
  "in the end I can make it",
  "I quit my job so mornings work",
  "je suis \u00e0 l'arr\u00eat de bus",
  "en arr\u00eat maladie",
  "n'arr\u00eatez pas de m'envoyer des textos",
  "je n'ai plus de questions",
  "annuler mon rendez-vous svp",
  "START",
  "UNSTOP",
  "YES",
  "thanks",
  "",
  ...SENT_BY_HONE,
  ...SENT_BY_HONE.map((text) => `Liked \u201c${text}\u201d`),
  ...SENT_BY_HONE.map((text) => `\u{1F44D} to \u201c${text}\u201d`),
];

describe("a plain-language request opts the client out exactly as STOP does", () => {
  it.each(OPTS_OUT.map((text) => [text]))("%j", async (text) => {
    const res = await say(text);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("<Response></Response>");
    expect(h.clientUpdates).toEqual([
      { id: "c1", values: { sms_opted_out_at: expect.any(String), sms_opt_out_source: "twilio_stop" } },
    ]);
    expect(h.suppressed).toEqual([["e1"]]);
    expect(h.audits.map((a) => [a.action, a.entity_id, a.metadata.source])).toEqual([
      ["sms_opt_out", "c1", "twilio_stop"],
      ["sms_opt_out", "e1", "twilio_stop"],
    ]);
  });
});

describe("a message that is not a request to stop texts writes nothing", () => {
  it.each(KEEPS_TEXTS.map((text) => [text]))("%j", async (text) => {
    const res = await say(text);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("<Response></Response>");
    expect(h.clientUpdates).toEqual([]);
    expect(h.suppressed).toEqual([]);
    expect(h.audits).toEqual([]);
  });
});

const NOUNS = ["texts", "the texts", "my reminders", "appointment reminders", "these messages", "text messages", "your texts"];
const STOP_VERBS = ["stop", "cancel", "end", "turn off", "quit"];
const STOPPED_FORMS = ["stopped", "cancelled", "canceled", "turned off", "ended", "switched off"];
const UNWANTED = ["I don't want", "I do not want", "I didn't ask for", "I never asked for", "I don't need", "I wouldn't want", "I don't wish for"];

const misread = (messages: string[], optsOut: boolean) => messages.filter((m) => isFreeTextOptOut(m) !== optsOut);

describe("every word order of a request is read the same way", () => {
  it("not wanting texts to stop keeps them", () => {
    const messages = NOUNS.flatMap((noun) => [
      ...STOP_VERBS.flatMap((verb) => [
        ...["Don't", "Do not", "Please don't", "Never", "Please do not ever"].flatMap((no) => [`${no} ${verb} ${noun}`, `${no} ${verb} sending ${noun}`]),
        ...UNWANTED.flatMap((no) => [`${no} you to ${verb} ${noun}`, `${no.replace(/ for$/, "")} to ${verb} ${noun}`, `${no} ${noun} to ${verb}`]),
      ]),
      ...STOPPED_FORMS.flatMap((stopped) => UNWANTED.flatMap((no) => [`${no} ${noun} ${stopped}`, `${no} ${noun} to be ${stopped}`])),
      `I don't want to stop getting ${noun}`, `I don't want to lose ${noun}`, `I don't want ${noun} to go away`,
    ]);
    expect(messages.length).toBeGreaterThan(1500);
    expect(misread(messages, false)).toEqual([]);
  });

  it("a message that only mentions stopping, or is about someone else, keeps texts", () => {
    expect(misread([
      "Please unsubscribe me from the waitlist, keep texting appointment reminders",
      "Stop texting my husband, please keep texting me",
      "Stop texting my wife, keep sending my reminders",
      "No more texts about sales, but keep texting",
      "No more texts about sales but keep sending appointment reminders",
      "Stop texting my wife but keep texting me",
      "No more texts about sales, keep my reminders, ok?",
      "No more sales texts, appointment reminders are still fine",
      "No more texts about sales, my reminders are okay with me",
      "No more sales texts, please keep texting me about my appointments",
      "Stop texting my son, keep the reminders coming please",
      "Unsubscribe me from the waiting list",
      "Opt me out of the wait list",
      "Remove me from the waitlist",
      "Take me off the waitlist please",
      "Unsubscribe me from your emails",
      "Stop texting me offers, keep the appointment reminders",
      "No more texts about sales but please. Keep sending my reminders",
      "What does unsubscribe mean?",
      "What happens if I unsubscribe?",
      "If I unsubscribe will I still get emails?",
      "Will I lose my appointment if I opt out of texts?",
      "What does opt out mean",
      "What happens when I stop the texts?",
      "Does unsubscribe cancel my booking?",
      "Stop texting my husband, keep texting me",
      "Please stop texting my wife",
      "Stop sending texts to my daughter",
      "Stop messaging him",
      "Don't send texts to my old number",
      "Stop sending my husband reminders",
      "Who unsubscribed me?",
      "I accidentally unsubscribed",
      "Why was I unsubscribed",
      "Did I unsubscribe by mistake?",
      "I think I unsubscribed by accident, please add me back",
      "My husband wants to unsubscribe",
      "Should I stop texting this number?",
      "I'll stop texting you now",
      "I will stop bothering you",
      "Sorry I'll stop sending messages",
      "I'm going to stop texting you now, see you at 3",
      "I have to stop texting now, my appointment is starting",
      "I've got to stop texting, driving",
      "I am gonna stop messaging now, thanks",
      "I should stop sending you messages so late",
      "We have to stop texting now, see you soon",
      "Can I stop by to pick it up",
      "I had to stop the car",
      "The reminders stopped",
      "Your texts stopped coming",
      "No more appointments for me this month",
      "No texts came through",
      "I got no reminders",
      "Stop by whenever",
      "Please resubscribe me",
      "I want to opt in",
      "How do I opt back in",
      "Cancel my reminder call",
      "Cancel the appointment",
      "Please end the session at 3",
      "Thanks for the reminders, no need to stop",
      "I don't have any messages from you",
      "I need to cancel",
      "The text said stop",
      "It says reply STOP to unsubscribe",
      "Do I have to text stop?",
      "When does the bus stop",
      "You can stop worrying",
    ], false)).toEqual([]);
  });

  it("still reads a first-person request to end the sender's own texts", () => {
    expect(misread([
      "I want to stop texts",
      "I need to stop getting texts",
      "I'd like to stop the text messages",
      "I have to stop receiving these texts",
      "I need you to stop texting me",
      "You have to stop texting me",
      "I have to stop texting now. Stop texting me",
      "I'm going to have to ask you to stop texting me",
    ], true)).toEqual([]);
  });

  it("a question or complaint that asks to stop opts out", () => {
    expect(misread([
      "Stop texting me, keep texting my husband",
      "Stop texting me. Keep sending the reminders to my wife",
      "Stop texting me, keep messaging him",
      "Stop texting me, continue texting her phone",
      "Keep texting me? No thanks, please stop texting me.",
      "I do not think reminders are fine, stop texting me",
      "I never said texts are fine, stop texting me",
      "Nobody told you messages are ok. Stop texting me",
      "Stop texting me, reminders are fine for my wife",
      "You can keep texting me if you want to be reported. Please stop texting me",
      "Keep texting me until I sue you. Stop texting me",
      "You think texts are fine? Stop texting me",
      "Stop texting me but keep my reminders by email",
      "I said stop texting me but you keep texting me",
      "Unsubscribe me from the waitlist and texts",
      "Stop, you keep texting me",
      "Stop the texts, keep sending emails",
      "Stop texting me, keep reminders by email",
      "Keep texting me and I'll report you. Stop",
      "Unsubscribe me from your list",
      "Unsubscribe from everything",
      "Take me off the waitlist and stop texting me",
      "How do I unsubscribe?",
      "How do I opt out",
      "How can I stop these texts?",
      "How do I stop getting texts",
      "Can I unsubscribe please",
      "Can you unsubscribe me",
      "I want to unsubscribe",
      "I'd like to unsubscribe",
      "I would like to opt out",
      "Please unsubscribe",
      "Unsubscribe me from texts",
      "unsubscribe",
      "I need to unsubscribe from this",
      "Stop texting me and my husband",
      "Stop texting my husband and me",
      "Stop texting my phone",
      "Please stop texting my cell number",
      "Stop texting my work phone",
      "I wish you would stop texting me",
      "I'd be happy if you would stop these texts",
      "I thought you will stop texting me",
      "What part of stop texting me don't you understand",
      "If you text me again I'll report you, stop",
      "Will you stop texting me",
      "Would you please stop sending me texts",
      "Why are you still texting me? Stop",
      "When will you stop texting me",
      "Who is this? stop texting me",
      "Wrong number stop texting me",
      "Wrong number please remove me",
      "I've asked you to unsubscribe me",
      "This is not her number, stop texting me",
      "Opt me out of reminders",
    ], true)).toEqual([]);
  });

  it("a French request opts out only when it is the whole clause", () => {
    expect(misread([
      "Arrêtez les textos",
      "Bonjour, pouvez-vous arrêter de m'envoyer des textos? Merci",
      "Merci pour le rappel mais arrêtez les messages svp",
      "Je ne veux plus recevoir vos messages",
      "Ne me contactez plus",
      "Je veux me désabonner",
      "Cessez de m'écrire immédiatement",
    ], true)).toEqual([]);
    expect(misread([
      "Je ne veux pas arrêter les messages",
      "Merci de ne pas arrêter les rappels",
      "Je ne voudrais pas arrêter les textos",
      "Pourquoi avez-vous arrêté les rappels?",
      "Arrêtez de texter ma soeur, pas moi",
      "Ne m'envoyez pas de facture, je paie sur place",
      "Ne me textez pas avant 9h svp",
      "Comment je me désabonne des courriels?",
      "Je ne me suis pas désabonné",
    ], false)).toEqual([]);
  });

  it("a client who says they did not stop texts keeps them", () => {
    const deeds = ["unsubscribe", "opt out", "opt out of texts", "stop the texts", "cancel my reminders", "turn off my reminders", "remove my number"];
    const messages = ["I didn't", "I did not", "I won't", "I will not", "I wouldn't", "I would not", "I haven't", "I shouldn't"].flatMap((no) => deeds.map((deed) => `${no} ${deed}`));
    expect(misread([...messages, "Didn't unsubscribe", "Did not opt out"], false)).toEqual([]);
  });

  it("a client whose request was not acted on is opted out", () => {
    const deeds = ["unsubscribe me", "opt me out", "stop the texts", "stop texting me", "remove me from your list", "cancel the texts"];
    const messages = ["You didn't", "You did not", "You never", "You don't", "Why didn't you", "Why won't you", "You still haven't"].flatMap((no) => deeds.map((deed) => `${no} ${deed}`));
    expect(misread([...messages, "I can't unsubscribe", "I cannot opt out", "I couldn't unsubscribe", "Didn't unsubscribe me"], true)).toEqual([]);
  });

  it("not wanting texts opts out, with or without a stop after it", () => {
    const messages = NOUNS.flatMap((noun) => [
      ...["", "Please ", "Can you ", "Hi, "].flatMap((lead) => STOP_VERBS.map((verb) => `${lead}${verb} ${noun}`)),
      ...["Stop sending me", "Please quit sending", "I don't want", "I do not want any more", "I no longer want", "I don't need", "No more", "Don't send me",
        "I don't want to get", "I don't want to receive", "I want you to stop", "I asked you to stop", "I told you to stop"].map((ask) => `${ask} ${noun}`),
      ...["stop", "please stop", "just stop", "so stop"].flatMap((end) => [`I don't want ${noun}, ${end}`, `I don't want ${noun} ${end}`]),
    ]);
    expect(misread(messages, true)).toEqual([]);
  });
});

describe("the plain-language path keeps the STOP route's guarantees", () => {
  it("a failed client write returns 500, so Twilio retries", async () => {
    h.failClientUpdate = true;
    expect((await say("please stop texting me")).status).toBe(500);
  });
  it("a failed waitlist write returns 500, so Twilio retries", async () => {
    h.failProspectSuppress = true;
    expect((await say("please stop texting me")).status).toBe(500);
  });
  it("a body that was changed after signing is refused and writes nothing", async () => {
    expect((await say("please stop texting me", "see you at 3")).status).toBe(403);
    expect(h.clientUpdates).toEqual([]);
  });
  it("HELP is still answered with the help text and writes nothing", async () => {
    expect(await (await say("HELP")).text()).toContain("<Message>");
    expect(h.clientUpdates).toEqual([]);
  });
  it("the longest text Twilio delivers is judged without a slow match", async () => {
    const started = performance.now();
    for (const unit of ["stop the ", "dont want ", "please ", "no more ", "ne "]) {
      await say(unit.repeat(1600 / unit.length));
    }
    expect(performance.now() - started).toBeLessThan(1000);
  });
  it("a far longer body than Twilio delivers does not slow the route down", async () => {
    const started = performance.now();
    for (const unit of ["a ", " ", "appointment ", "ne me "]) await say(unit.repeat(80_000 / unit.length));
    expect(performance.now() - started).toBeLessThan(2000);
  });
});
