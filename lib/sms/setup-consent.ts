export type SetupPath = "shared" | "dedicated" | "toll_free";

type ConsentPart = { statement: string; more: readonly string[] };
type SetupConsent = { version: string; clientsOptIn: ConsentPart; second: ConsentPart };

const DETAILS_AND_CLIENTS = "These details are right, and I only text clients who agreed.";
const WHO_AND_WHAT = [
  "Your studio is the sender, and each text names it.",
  "Texts are only about appointments and your waitlist, never marketing.",
  "Clients agree on your booking form, on your waitlist form, or in a record you make of consent given outside Hone.",
] as const;
const OWN_NUMBER = {
  statement: DETAILS_AND_CLIENTS,
  more: [
    ...WHO_AND_WHAT,
    "When a client replies STOP, Hone stops texting them.",
    "Anyone who texts HELP to your number is shown your support contact, so don't use a personal mobile.",
  ],
} as const;

// Constraint: the owner's record is this exact wording, so any change here needs a new version.
export const SETUP_CONSENT = {
  shared: {
    version: "sms_sender_owner_consent_v6",
    clientsOptIn: {
      statement: DETAILS_AND_CLIENTS,
      more: [...WHO_AND_WHAT, "Your support contact is public, so don't use a personal mobile."],
    },
    second: {
      statement: "This number is shared. If a client replies STOP, texts from every studio using it stop for them.",
      more: [
        "The number is Hone's and Canadian, and it texts Canadian mobiles only.",
        "Clients can't reply to your studio on it. A client who texts HELP gets Hone's support address.",
        "Hone reviews your request before any text goes out, and sends no test text.",
      ],
    },
  },
  dedicated: {
    version: "sms_sender_owner_consent_v7",
    clientsOptIn: OWN_NUMBER,
    second: {
      statement: "Send one test text to my mobile. Message and data rates may apply.",
      more: [
        "The test text comes from your new number and goes only to the mobile you verify, which must be your own.",
        "Texts to clients start once the phone carrier approves the number.",
      ],
    },
  },
  toll_free: {
    version: "sms_sender_owner_consent_v8",
    clientsOptIn: OWN_NUMBER,
    second: {
      statement: "No texts go to clients until the phone carrier approves this number.",
      more: ["Hone sends no test text from it.", "While you wait, appointment reminders still go out by email."],
    },
  },
} as const satisfies Record<SetupPath, SetupConsent>;

export function consentDisclosures(path: SetupPath): string[] {
  const { clientsOptIn, second } = SETUP_CONSENT[path];
  return [...clientsOptIn.more, ...second.more];
}

const asShown = (part: ConsentPart) => [part.statement, ...part.more].join(" ");

export function recordedConsent(path: SetupPath): { version: string; clientsOptIn: string; second: string } {
  const { version, clientsOptIn, second } = SETUP_CONSENT[path];
  return { version, clientsOptIn: asShown(clientsOptIn), second: asShown(second) };
}
