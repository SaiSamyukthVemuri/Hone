// Constraint: written from Twilio's own page for each code; a code without a page here is never explained.
export type Rejection = {
  wrong: string;
  fix: string;
  who: "owner" | "hone";
  honePages?: true;
};

export type RejectionReason = { codes: number[]; text: string };
export type RejectionSummary = {
  reasons: RejectionReason[];
  guidance: number[];
  codes: readonly number[];
  unexplained: boolean;
  honePages: boolean;
};

const BUSINESS = "Check your legal business name, address, phone number and website, and make them match your official records.";
const CONSENT = "Describe how clients agree to texts, and give a link or a picture that shows that step.";
const WEBSITE = "Enter the exact address of your studio's website, and check that it opens for everyone without a login.";
const LINK = "Use a full link to your own website that starts with https, and no link shortener.";
const USE = "Choose the kind of texts your studio sends, such as appointment confirmations and reminders, and describe those same texts.";
const PRIVACY = "Give a working link to your studio's privacy policy.";
const SHARING = "Change the policy so that mobile numbers and consent to texts are never shared, then give its link.";
const SEPARATE = "Show a separate consent for each kind of text.";
const AGE = "Describe how you check age. If your texts have nothing for adults only, say so.";
const POLITICAL = "If your texts are not political, choose another kind of texts. If they are, enter a valid Campaign Verify code.";
const FROM_BUSINESS = "Describe the texts your studio sends to its clients.";
const CLIENT_AGREES = "Show the step where a client agrees to texts.";
const DISCLOSE =
  "Show sign-up wording that names your studio and says what the texts are about, how often you text, that message and data rates may apply, and how to get help and stop, with links to the terms and the privacy policy.";
const TERMS =
  "Give a link to terms that name your studio and say what the texts are about, how often you text, that message and data rates may apply, that carriers are not liable for delays, and how to get help and stop.";
const CONFIRM = "Give a confirmation text that names your studio and says how often you text, that message and data rates may apply, and how to get help and stop.";
const HELP = "Give a HELP reply that names your studio, gives a way to reach you and says how to stop.";
const MISREAD = "If Twilio misread your request, describe your services and your texts more exactly. Otherwise Twilio can't approve this number for those texts.";
const NOT_AGAIN = "Twilio does not accept this request again.";
const FOR_HONE = "This is for Hone to correct.";

const owner = (wrong: string, fix: string): Rejection => ({ wrong, fix, who: "owner" });
const signUp = (wrong: string, fix: string): Rejection => ({ wrong, fix, who: "owner", honePages: true });
const notAllowed = (about: string): Rejection => owner(`Twilio read your texts as ${about}, which it does not allow.`, MISREAD);
const closed = (wrong: string): Rejection => ({ wrong, fix: NOT_AGAIN, who: "hone" });
const forHone = (wrong: string): Rejection => ({ wrong, fix: FOR_HONE, who: "hone" });

export const TOLL_FREE_REJECTIONS: Readonly<Record<number, Rejection>> = {
  30437: owner("The time for a faster review has passed.", "You can still send corrected details. Twilio reviews them in the normal order."),
  30440: forHone("Twilio could not finish the review and gave no exact reason."),
  30441: notAllowed("sexual content"),
  30442: notAllowed("unwanted messages (spam)"),
  30443: notAllowed("advertising for loans"),
  30444: notAllowed("fraud or a misleading offer"),
  30445: owner("Twilio could not confirm your business details.", BUSINESS),
  30446: owner("The way clients agree to texts was not clear enough. Clients must choose texts themselves, knowing what they get.", CONSENT),
  30447: forHone("Twilio does not see this number as set up yet."),
  30448: owner("Your request did not say that some of your texts are for adults only.", AGE),
  30449: owner("A link in your sample text was not accepted.", LINK),
  30451: owner("Twilio could not check your business address.", "Enter the full street address as it stands in your official records."),
  30452: owner("Twilio could not check your business email address.", "Enter an email address that works and belongs to your studio."),
  30455: notAllowed("hateful content"),
  30456: owner("Twilio read your texts as advertising for alcohol.", AGE),
  30457: notAllowed("advertising for firearms"),
  30458: notAllowed("advertising for tobacco or vaping"),
  30459: notAllowed("advertising for cannabis or CBD"),
  30460: notAllowed("collecting debts for another company"),
  30461: notAllowed("gambling"),
  30462: notAllowed("a prize draw"),
  30463: notAllowed("stock tips"),
  30464: notAllowed("advertising for cryptocurrency"),
  30465: notAllowed("a risky investment or get-rich offer"),
  30466: notAllowed("a debt reduction offer"),
  30467: notAllowed("a credit repair offer"),
  30468: notAllowed("collecting contacts for other companies"),
  30469: notAllowed("advertising for illegal goods"),
  30470: notAllowed("misleading marketing"),
  30471: owner("The link in your sample text is not secure.", LINK),
  30472: owner("Twilio could not confirm that your business exists.", BUSINESS),
  30473: owner("Twilio could not open or confirm your website.", WEBSITE),
  30474: owner("The request did not clearly say which business sends the texts.", "Enter your own studio's legal name, address, website and contact details."),
  30475: signUp("Agreeing to texts was joined with agreeing to something else.", "Show that clients agree to texts on their own, with a separate box."),
  30476: owner("The request did not show how clients agree to texts.", CONSENT),
  30477: signUp("Your privacy policy or terms allow sharing client details with other companies.", SHARING),
  30478: forHone("Twilio sees this number used for more than one business."),
  30479: forHone("Twilio asks why more than five numbers are needed."),
  30480: notAllowed("an attempt to trick people into giving private details"),
  30481: forHone("The request was cancelled, so a new one is needed."),
  30482: owner("Your email address does not clearly belong to your business.", "Use an address at your website's domain, or show the address you entered on your website."),
  30483: owner("The contact person was not accepted.", "Enter the first and last name, email and phone number of a real person at your studio."),
  30484: owner("Your business name does not match your website or official records.", "Enter the legal name exactly as registered. If clients know you by another name, enter that as your trade name."),
  30486: signUp("The reply to HELP was missing details.", HELP),
  30487: owner("You registered as a charity, but there was no proof of that.", "Add the proof of your 501(c)(3) status."),
  30488: owner("The name clients know you by (DBA) is missing or not exact.", "Enter your trade name exactly as it is registered and as clients see it."),
  30489: owner("Your website is not finished or not active.", "Give the address of a finished page that shows your studio and its services."),
  30490: owner("Your social media page is too new or not active.", "Give an active page or a website that shows your studio and its services."),
  30491: owner("Your website asks for a password or login.", WEBSITE),
  30492: owner("Your website does not show your studio's name.", "Show the studio name you registered on your website, or enter the name your website shows."),
  30493: signUp("The link to your terms is missing, does not open or says nothing about texts.", TERMS),
  30494: forHone("The request is missing the name of the texting platform."),
  30495: owner("The number of texts a month is too high for what you described.", "Choose a number that fits your studio, or explain why you need more."),
  30496: owner("The kind of texts you chose and your description do not match.", USE),
  30497: owner("The description of your texts is incomplete or is about something else.", USE),
  30498: owner(
    "The way you described collecting client consent doesn't match the example you provided.",
    "Please update your information to reflect how your studio collects permission to send text messages.",
  ),
  30499: owner("Your sample text does not fit the kind of texts you chose.", "Give a real example of a text your clients get, with your studio's name in it."),
  30501: owner("The Campaign Verify code for political texts is not valid.", POLITICAL),
  30502: owner("Political texts need a Campaign Verify code.", POLITICAL),
  30503: signUp("The text that confirms sign-up is missing details.", CONFIRM),
  30504: signUp("One consent covered several kinds of texts.", SEPARATE),
  30505: signUp("Clients had to agree to texts to go on.", "Show that clients can say no to texts and still go on."),
  30506: signUp("The step where clients agree does not clearly name your studio.", "Show a consent step with your studio's name in it."),
  30507: owner("The way clients agree does not fit the kind of texts you chose.", "Describe consent for the same kind of texts you send."),
  30508: signUp("The box for texts was already ticked.", "Show an empty box that clients tick themselves."),
  30509: owner("Twilio could not open the page that shows how clients agree.", "Give a link to that page that opens for everyone without a login."),
  30510: owner("The picture of your consent step was cut off, hard to read or without your studio's name.", "Upload a complete, clear picture that shows your studio's name."),
  30511: owner("You ask for consent in person or by phone, but your words were missing.", "Write down exactly what you say when you ask a client."),
  30512: owner("Your texts need an age check before people sign up.", AGE),
  30513: signUp("The wording did not clearly say that clients agree to texts.", "Show wording that says clients agree to get texts from your studio."),
  30515: owner("The request had no valid example of how clients agree to texts.", CONSENT),
  30516: owner("This kind of texts needs a second yes from each client.", "Describe how clients confirm a second time, for example by replying YES."),
  30517: owner(
    "Reminders about a shopping cart have their own rules.",
    "If you don't send those reminders, choose another kind of texts. If you do, describe the consent, the privacy policy and how many you send.",
  ),
  30518: signUp("The sign-up wording is missing details that must be there.", DISCLOSE),
  30519: owner("Your website collects personal details but shows no privacy policy.", PRIVACY),
  30520: signUp("Your privacy policy says that consent to texts can be shared.", SHARING),
  30521: signUp("Consent to texts is shared with other companies.", SHARING),
  30522: signUp("The terms for texts are incomplete or hard to find from the consent step.", TERMS),
  30523: closed("Twilio sees your website's address as high risk."),
  30524: closed("Twilio sees a possible fraud risk in this request."),
  30525: owner("Your texts or your request used a shortened link.", LINK),
  30526: closed("Twilio found serious problems with your website's address."),
  30527: owner(
    "Your business registration number is missing or not valid.",
    "Enter your EIN and the legal name exactly as the IRS has them. A new EIN can take up to two weeks to show. If you work for yourself without an EIN, choose sole proprietor.",
  ),
  30528: closed("Twilio read your texts as something US federal law does not allow."),
  30529: owner("Texts about alcohol need an age check.", AGE),
  30530: owner("The business type you chose does not match your official records.", "Choose the type your business is registered as."),
  30531: signUp("The reply to HELP was missing details.", HELP),
  30532: owner("Twilio read your texts as personal, not from a business.", FROM_BUSINESS),
  30533: owner("Twilio read your texts as messages between people, not from a business.", FROM_BUSINESS),
  30534: owner("The request reads like a test.", "Describe your real studio and the texts it sends."),
  30535: owner("Texts that people pass on to friends have their own rules.", "Leave those texts out if your studio doesn't use them."),
  30536: owner("The link to your privacy policy is missing, does not open or is empty.", PRIVACY),
  30537: owner("Your texts do not fit the business on your website.", "Describe texts about the services your website shows, or give the right website."),
  30538: owner("One of the kinds of texts you chose has no sample text.", "Add a sample for each kind, or choose only the kinds you send."),
  30539: signUp("The words for stopping texts were not accepted.", "Say that clients can reply STOP to stop texts."),
  30540: signUp("The written step that confirms sign-up is missing or incomplete.", CONFIRM),
  30541: owner("Political texts need a committee number.", "Enter your FEC or state committee number, or choose another kind of texts if yours are not political."),
  30542: owner("Twilio read your texts as political, but you chose another kind.", "Choose Political if they are. If they are not, describe your texts more exactly."),
  30543: owner("The link to your sign-up page is missing.", "Give a link to the page where clients agree to texts."),
  30544: signUp("The sign-up wording does not say what your texts are about.", DISCLOSE),
  30545: signUp("The sign-up wording does not say how often you text.", DISCLOSE),
  30546: signUp("The time to make the sign-up changes you agreed to has passed.", "Make those changes first, then send your request again."),
  30547: signUp("The sign-up wording does not say how to stop texts.", DISCLOSE),
  30548: signUp("One consent covered donation requests and other texts.", SEPARATE),
  30549: signUp("The sign-up wording has no link to your terms.", DISCLOSE),
  30550: signUp("The sign-up wording has no link to your privacy policy.", DISCLOSE),
  30551: signUp("The sign-up wording does not say that the messages are texts.", DISCLOSE),
  30552: owner("The proof of consent shows your staff agreeing, not a client.", CLIENT_AGREES),
  30553: owner("Texts were the only way to get a security code.", "Offer another way to get the code. If your studio sends no codes, choose another kind of texts."),
  30554: owner("Donations were taken by text reply.", "Send people to a secure page to give. If your studio asks for no donations, leave them out."),
  30555: owner("The proof of consent stops before the step where clients agree.", CLIENT_AGREES),
  30556: signUp("One consent covered texts together with email or calls.", "Show a consent that is only for texts."),
  30557: signUp("Your terms do not name the business you registered.", TERMS),
  30558: signUp("Your terms do not say how often you text.", TERMS),
  30559: signUp("Your terms do not say what your texts are about.", TERMS),
  30560: signUp("Your terms do not say how to get help.", TERMS),
  30561: signUp("Your terms do not say how to stop texts.", TERMS),
  30562: signUp("Your terms do not say that message and data rates may apply.", TERMS),
  30563: signUp("Your terms do not say that carriers are not liable for delays.", TERMS),
  30564: signUp("The links to your terms and privacy policy are not next to the consent wording.", "Show both links beside the place where clients agree."),
  30565: notAllowed("advertising for prescription or weight-loss medicine"),
  30566: notAllowed("help with cheating at school"),
  30567: notAllowed("a phishing message or a phishing test"),
  30568: signUp("The sign-up wording does not name your studio.", DISCLOSE),
  30569: signUp("The sign-up wording does not say that message and data rates may apply.", DISCLOSE),
  30570: signUp("The sign-up wording does not say how to get help.", DISCLOSE),
  30915: owner("The name you entered as a sole proprietor has a company word in it, such as LLC.", "Leave that word out, or choose the type your company is registered as."),
};

export const twilioGuidanceUrl = (code: number) => `https://www.twilio.com/docs/api/errors/${code}`;
export const TWILIO_HELP_URL = "https://help.twilio.com/";

const forHoneToCorrect = (code: number) => TOLL_FREE_REJECTIONS[code]?.who === "hone";
const neverAgain = (code: number) => TOLL_FREE_REJECTIONS[code]?.fix === NOT_AGAIN;

export const honeHasAPart = (codes: readonly number[]): boolean => codes.some(forHoneToCorrect);

// Constraint: one code Twilio never takes again closes the request, whatever else the owner could correct.
export function onlyHoneCanCorrect(codes: readonly number[]): boolean {
  return codes.some(neverAgain) || (codes.length > 0 && codes.every(forHoneToCorrect));
}

// Constraint: codes that share a correction become one entry, so no sentence is ever said twice.
export function summarizeRejections(given: readonly number[], correctable: boolean): RejectionSummary {
  const codes = [...new Set(given)];
  const known = codes.filter((code) => TOLL_FREE_REJECTIONS[code]);
  const groups = new Map<string, { codes: number[]; wrong: Set<string> }>();
  for (const code of known) {
    const { wrong, fix } = TOLL_FREE_REJECTIONS[code]!;
    const group = groups.get(fix) ?? { codes: [], wrong: new Set<string>() };
    group.codes.push(code);
    group.wrong.add(wrong);
    groups.set(fix, group);
  }
  return {
    reasons: [...groups].map(([fix, group]) => ({ codes: group.codes, text: [...group.wrong, ...(correctable ? [fix] : [])].join(" ") })),
    guidance: known.filter((code) => TOLL_FREE_REJECTIONS[code]!.fix !== FOR_HONE),
    codes,
    unexplained: known.length < codes.length || codes.length === 0,
    honePages: correctable && known.some((code) => TOLL_FREE_REJECTIONS[code]!.honePages === true),
  };
}
