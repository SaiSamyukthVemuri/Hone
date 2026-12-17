import names from "@/scripts/lib/bypass-token-names.json";

const MAX_DECODE_ROUNDS = 4;
const VALUE = String.raw`(?![$*])[^\s"'&,;}\\]+`;
const caseless = (name: string) => name.replace(/[a-z]/gi, (c) => `[${c.toLowerCase()}${c.toUpperCase()}]`);
const BYPASS_NAME = `(?:${[...names.params, ...names.envNames].map(caseless).join("|")})`;
const BYPASS_KEY_RE = new RegExp(`^${BYPASS_NAME}$`);

export const STRIPE_SECRET_PATTERNS: readonly RegExp[] = [
  /\b(?:pi|seti)_[A-Za-z0-9]+_secret_[A-Za-z0-9]+/g,
  /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]+/g,
  /\bwhsec_[A-Za-z0-9]+/g,
];
const BYPASS_ASSIGNMENT_RE = new RegExp(`(${BYPASS_NAME}${names.separator})${VALUE}`, "g");
const URL_TOKEN_RE = /[^\s"'<>]+/g;

function redactPlain(text: string, placeholder: string): string {
  let out = text.replace(BYPASS_ASSIGNMENT_RE, (_m, head: string) => head + placeholder);
  out = out.replace(URL_TOKEN_RE, (token) => {
    const q = token.indexOf("?");
    if (q < 0 || !/webhook/i.test(token.slice(0, q))) return token;
    return token.slice(0, q + 1) + token.slice(q + 1).replace(/=[^&]+/g, `=${placeholder}`);
  });
  for (const re of STRIPE_SECRET_PATTERNS) out = out.replace(re, placeholder);
  return out;
}

function decodeOnce(text: string): string {
  return text
    .replace(/%([0-7][0-9a-f])/gi, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\u00([0-7][0-9a-f])/gi, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\(["'\\/])/g, "$1");
}

// Security: decoded text is only probed; a credential found after decoding withholds the whole string.
export function redactCredentials(text: string, placeholder = "[redacted]"): string {
  const out = redactPlain(text, placeholder);
  let probe = out;
  for (let round = 0; round <= MAX_DECODE_ROUNDS; round += 1) {
    const decoded = decodeOnce(probe);
    if (decoded === probe) return out;
    if (redactPlain(decoded, placeholder) !== decoded) return placeholder;
    probe = decoded;
  }
  return placeholder;
}

export function isCredentialKey(key: string): boolean {
  return BYPASS_KEY_RE.test(key) || redactCredentials(key) !== key;
}
