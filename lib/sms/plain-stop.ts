const CLAUSE_BREAKS = /[.!?,;:\n]+/;
// Constraint: a line that ends in a negation runs on, unless the next line is a STOP by itself.
const RUN_ON_LINE = /\b((?:do|did|would)(?:n['\u2018\u2019]?t| not)|never)((?: want| ask| wish| like| need)?(?: you| u)?(?: to)?)[ \t]*[\r\n]+(?!\s*stop\W*(?:[\r\n]|$))/gi;

function plainWords(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[\u2018\u2019'`]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const TEXTS = "(?:texts|txts|texting|txting|textin|messages|msgs|messaging|sms|reminders|notifications|communications?)\\b";
const DETAIL = "(?:(?:all|any|more|of|the|these|those|this|your|my|me|us|to|with|and|sending|getting|receiving|get|receive|calling|emails|automated|appointment|reminder|text|sms|w) ){0,6}";
const TEXT_ME = "(?:text|txt|message|msg|contact|sms) (?:me|us|this number)\\b";
const UNTIL = "(?:until|till)(?! (?:further notice|i (?:say|tell|ask|opt|sign|agree)))";
const AT_TIMES = `(?:${UNTIL}|while|during|(?:at|before|after) (?:night|noon|midnight|work|\\d{1,2}(?:am|pm)?))`;
const TIME_LIMIT = `(?! (?:again )?(?:${AT_TIMES}|today|tonight|right now|so)\\b)`;
const DO_NOT = "(?:dont|do not)";
const WRONG_NUMBER = "(?:sorry )?(?:(?:(?:you|u) (?:have|got)|youve got|this is|its) )?(?:the |a )?wrong (?:number|person)";
const FOR_GOOD = "(?: (?:again|any ?more|ever|at all|please|thanks|thank you))*$";

const FR_TEXTS = "(?:textos?|sms|messages?|rappels?)";
const FR_START = "(?:^|\\b(?:mais|et|donc) )(?:(?:svp|bonjour|bonsoir|merci|de|sil vous plait|(?:pouvez|pourriez) vous|veuillez|comment|je|veux|voudrais|souhaite|me) ){0,5}";
const FR_END = "(?: (?:svp|stp|sil vous plait|sil te plait|merci|maintenant|immediatement|tout de suite)){0,3}$";

const REQUESTS = [
  `\\b(?:stop|quit|cease) ${DETAIL}${TEXTS}`,
  "\\b(?:stop|quit) (?:(?:sending|me|the|this) ){0,3}(?:text|txt|message|msg)(?: me\\b|$)",
  "(?<!\\bthe )\\b(?:cancel|end|turn off) (?:(?:all|the|these|those|my|your|text|sms|appointment) ){0,3}(?:texts|messages|sms|reminders|notifications)\\b",
  "\\b(?:stop|quit) (?:contacting|spamming|bothering|harassing) (?:me|us)\\b",
  "\\bstop sending(?: me)?(?: (?:these|this|those|stuff|things|anything))?$",
  `(?<!^(?:you|u) |\\b(?:if|since|because|when|why) (?:you|u) )\\b(?:${DO_NOT}|never|not to) (?:ever |please )?${TEXT_ME}${TIME_LIMIT}`,
  `\\b(?:${DO_NOT}|no longer) (?:want|wish|need|consent|send|keep sending) ${DETAIL}${TEXTS}`,
  `\\b(?:${DO_NOT}|no longer) (?:want|wish) (?:(?:you|u|anyone) (?:to )?|to be )(?:text|message|contact)(?:ing|ed)?(?: me\\b| us\\b| any ?more\\b| again\\b|$)`,
  `(?<!\\b(?:got|get|have|had|received|were|are) )\\bno more ${DETAIL}${TEXTS}`,
  "^(?:please )?no (?:texts|text messages|texting)(?: please| thanks| thank you)?$",
  "\\bunsubscribe\\b",
  `\\bopt (?:me |us )?out(?: please| thanks| now|$| (?:of|from) ${DETAIL}${TEXTS})`,
  "\\b(?:remove|delete) me(?: please| now| thanks)?$",
  `\\b(?:remove me|take me) (?:from|off) ${DETAIL}${TEXTS}`,
  "^(?:please )?revoke$|\\brevoke (?:my )?(?:text |sms )?consent$",
  "\\boptout\\b|\\bleave me alone$",
  "\\b(?:remove me|take me|(?:remove|take) my number) (?:from|off|out)(?: of)? (?:(?:your|this|the|all|any|text|texting|sms|message|messaging|contact|phone) ){0,4}lists?\\b",
  "\\b(?:delete|remove|lose) (?:my|this) (?:phone |cell )?number\\b",
  "\\btake (?:my|this) (?:phone |cell )?number (?:off|out of) (?:your|the) (?:systems?|database|records)\\b",
  `^(?:(?:and|but|so|${WRONG_NUMBER}) )?(?:(?:please|pls|plz) ${DO_NOT} (?:text|message|contact)|${DO_NOT} (?:text|message|contact) (?:again|any ?more))${FOR_GOOD}`,
  `^(?:(?:${WRONG_NUMBER}|please|pls|plz|hi|hello|hey|ok|okay|no|so|and|but|sorry) ){0,3}(?:can|could|would|will|do) (?:you|u) (?:mind not (?:texting|messaging|contacting)|please not (?:text|message|contact))(?: (?:me|us|this number))?${FOR_GOOD}`,
  `^(?:(?:${WRONG_NUMBER}|please|pls|plz|just|hi|hello|hey|ok|okay|no|yes|so|and|now|(?:can|could|would|will) (?:you|u)|i (?:already )?(?:said|texted|sent|replied)|i (?:already )?(?:told|asked) you to|i (?:want|need) (?:you|this|it) to|make (?:it|this)) ){0,5}stop(?: (?:${WRONG_NUMBER}|stop|it|this|that|these|now|please|pls|plz|thanks|thank you|already|immediately|asap|all|everything|right now|ok|okay)){0,5}$`,
  "^(?:svp |bonjour |merci d)?(?:arret|arrete|arretez|arreter|cessez|stop)(?: (?:svp|stp|sil vous plait|sil te plait|merci|ca|tout|maintenant)){0,3}$",
  `${FR_START}(?:arrete|arretez|arreter|cesse|cessez|cesser) (?:(?:de (?:me |m)?|d)(?:texter|ecrire|contacter|envoyer)(?: (?:des|de|les|vos) ${FR_TEXTS})?|(?:svp )?(?:(?:les|ces|vos|tous|de|des) ){0,4}${FR_TEXTS})${FR_END}`,
  `${FR_START}ne (?:me |m)(?:(?:textez|texte|texter|ecrivez|ecris|ecrire|contactez|contacte|contacter) (?:plus|pas)|(?:envoyez|envoie|envoyer) (?:plus|pas) (?:de |des |vos |aucun )?${FR_TEXTS})${FR_END}`,
  `${FR_START}ne (?:veux|souhaite|desire) (?:plus|pas) (?:(?:recevoir|de|des|ces|vos|les|aucun) ){0,4}${FR_TEXTS}${FR_END}`,
  `${FR_START}plus (?:de|aucun) ${FR_TEXTS}${FR_END}`,
  `${FR_START}(?:desabonner|desabonnez|desabonne|desinscrire|desinscrivez|desabonnement|desinscription)(?: moi)?${FR_END}`,
].map((source) => new RegExp(source));

const ASK = `(?:stop|quit|cease|cancel|end|turn off|no more|(?:${DO_NOT}|no longer) (?:want|wish|need|send|keep sending)) ${DETAIL}`;

const NOT_WANTED = "(?:dont|do not|didnt|did not|wouldnt|would not|never) (?:want|wanted|ask|asked|wish|like|say|said|mean|meant|need|tell|told)";
const STOP_WORD = "(?:stop|quit|cease|cancel|end|turn off|switch off|unsubscribe|opt|remove|delete|lose|take|revoke)";
const SOMEONE_ELSE = "(?:him|her|them|my old (?:number|phone)|(?:my|his|her|our|their) (?!(?:[a-z]+ )?(?:phone|cell|mobile|number|line)\\b)[a-z]+)\\b(?! and (?:me|i|myself)\\b)";
const NOT_DONE = "didnt|did not|wont|will not|wouldnt|would not|havent|have not|shouldnt|should not";
const STOPPED = "(?:stopped|ended|cancelled|canceled|turned off|switched off|removed|deleted|taken)";

// Constraint: each match is cut out of its clause, so it cancels only the words it covers.
const NOT_A_REQUEST = [
  `\\b${NOT_WANTED} (?:(?:you|u|them|it|for|that) ){0,3}(?:to )?(?:be )?(?:${STOP_WORD}|${STOPPED})\\b`,
  `\\b${NOT_WANTED} (?:for )?${DETAIL}${TEXTS} (?:to (?:be )?(?:${STOP_WORD}|${STOPPED}|go away)|${STOPPED})\\b`,
  `\\b${ASK}(?:messages|msgs|messaging|reminders|notifications|communications?)(?: me| us)? (?:by|via|through|over|on|in) (?:my |your )?e ?mails?\\b(?! (?:and|or|nor) (?:by |via )?(?:text|txt|sms)(?! me))`,
  `\\b${ASK}(?:contacting|${TEXTS})(?: me| us)? (?:again )?(?:${AT_TIMES}|so (?:much|often|many|late|early))\\b`,
  /(?<!\b(?:you|u) )\b(?:dont|do not|never|not to) (?:ever |please )?(?:remove|delete|lose|take|turn off|revoke|cease)\b/,
  /(?<!^(?:(?:and|but|so|why|because) )?(?:you|u) )\b(?:dont|do not|never|not to|ne) (?:ever |please )?(?:stop|quit|cancel|end|unsubscribe|opt)\b/,
  `\\bdid (?:you|u|they|it|we|i) (?:guys |all )?${STOP_WORD}\\b`,
  /\b(?:bus|train|tram|subway|metro|streetcar|next|last|my|the|a|one|more|non) stop\b/,
  /\bi (?:cant|cannot|wont|will not) stop\b/,
  `\\bi (?:${NOT_DONE}) (?:ever |just |actually )?${STOP_WORD}\\b`,
  `^(?:${NOT_DONE}) (?:unsubscribe|opt)\\b(?! me\\b)`,
  /\b(?:unsubscribe|opt) (?:me )?(?:out )?(?:from|of) (?:(?:the|your|this|all|new|client) )*(?:emails?|e mails?|newsletters?|wait ?list|waiting list|calendar)\b(?! (?:and|or) (?:the |your |all )?(?:texts|text|sms|messages))/,
  /\bstop to (?:opt out|unsubscribe|end|cancel)\b/,
  `\\b(?:(?:if|when|once|should) (?:i|we)|(?:my|his|her|our) [a-z]+ (?:wants?|needs?|asked|would like) to) (?:ever |just )?${STOP_WORD}\\b`,
  /\bdoes (?:the word )?(?:stop|unsubscribe|opt out)\b|^(?:what )?(?:would|will|is) (?:unsubscribe|unsubscribing|opting out)\b/,
  /\bi(?:ll| will) (?:just |now )?(?:stop|quit|cease)\b/,
  /(?:\b(?:i|im|ive|we|were|weve) (?:(?:am|are|have|had|got|just|really|probably|now|going|about|to|gonna|gotta|must|should|better|can) ){1,5}|(?:^|\b(?:and|so|but) )(?:will|gonna|gotta|have to) (?:just |now )?)(?:stop|quit|cease) (?:texting|txting|textin|messaging|sending)\b(?! (?:me|us|from)\b)/,
  `\\b(?:stop|quit|cease|${DO_NOT}|never) (?:text|texting|message|messaging|msg|contact|contacting|call|calling) ${SOMEONE_ELSE}`,
  `\\b${ASK}${TEXTS} (?:to|for) ${SOMEONE_ELSE}`,
].map((source) => new RegExp(source, "g"));

const STILL_WANTS_TEXTS =
  /^(?:(?:but|and|so|ok|okay|just|only|the|my|your|other|regular|text|sms|appointment|booking|visit|calendar|confirmation) )*(?:texts|messages|reminders) are (?:still |all )?(?:fine|ok|okay|good)(?: (?:thanks|thank you|please|though|(?:with|by|for) me|by text|by sms))*$/;

const KEEP_TEXTING =
  /^(?:(?:but|and|please|just|you can|do) )*(?:keep|continue) (?:(?:texting|messaging)(?: me| us)?|(?:(?:sending|getting|receiving|with|me|the|my|your|appointment|booking|visit) )*(?:texts|messages|reminders))(?: (?:about|for) (?:my |the )?(?:appointments?|bookings?|visits?))?(?: (?:please|thanks|thank you|though|ok|okay|by text|by sms|to me|coming))*$/;

const ASKED_PART = /[^.!?,;:\n]+(\??)/g;

function wantsTexts(body: string): boolean {
  return body
    .replace(ASKED_PART, (part, asked) => (asked ? "." : part))
    .split(CLAUSE_BREAKS)
    .flatMap((clause) => plainWords(clause).split(/ but |^but /))
    .some((clause) => STILL_WANTS_TEXTS.test(clause) || KEEP_TEXTING.test(clause));
}

// Constraint: Twilio delivers at most 1,600 characters; the cut bounds the time any input can take.
const LONGEST_TEXT = 1600;

// Constraint: a phone's reaction quotes Hone's own "Reply STOP to opt out" back, and that is not a request.
export function isFreeTextOptOut(text: string): boolean {
  const body = text.slice(0, LONGEST_TEXT);
  const clauses = body.replace(RUN_ON_LINE, "$1$2 ").split(CLAUSE_BREAKS).map(plainWords);
  if (wantsTexts(body)) return false;
  return clauses.some((clause) => {
    const rest = NOT_A_REQUEST.reduce((words, r) => words.replace(r, "|"), clause);
    return REQUESTS.some((r) => r.test(rest));
  });
}
