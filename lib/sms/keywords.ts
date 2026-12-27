
export const SMS_OPT_OUT_KEYWORDS: ReadonlyArray<string> = [
  "STOP",
  "STOPALL",
  "UNSUBSCRIBE",
  "CANCEL",
  "END",
  "QUIT",
  "OPTOUT",
  "REVOKE",
];

// Constraint: the older account counts only the words it always counted (owner condition, 25 Dec).
export const OLDER_ACCOUNT_STOP_WORDS: ReadonlyArray<string> = ["STOP", "STOPALL", "UNSUBSCRIBE", "CANCEL", "END", "QUIT"];

export const SMS_START_KEYWORDS: ReadonlyArray<string> = ["START", "UNSTOP"];

export const SMS_HELP_KEYWORDS: ReadonlyArray<string> = ["HELP", "INFO"];

export const FREE_TEXT_CLAUSE_BREAKS: ReadonlyArray<{ char: string; name: string }> = [
  { char: ".", name: "full stop" },
  { char: "!", name: "exclamation mark" },
  { char: "?", name: "question mark" },
  { char: ",", name: "comma" },
  { char: ";", name: "semicolon" },
  { char: "\n", name: "line break" },
];

export const FREE_TEXT_STOP_PHRASES: ReadonlyArray<string> = [
  "stop texting me",
  "stop texting",
  "do not text me again",
  "no more texts please",
  "please stop",
  "stop please",
  "unsubscribe me",
  "remove me",
  "opt me out",
  "opt out",
  "dont text me",
  "do not text me",
  "no more texts",
];
