const IGNORABLE = /\p{Default_Ignorable_Code_Point}/u;

export function defaultIgnorableRanges() {
  const ranges = [];
  let start = -1;
  for (let cp = 0; cp <= 0x110000; cp += 1) {
    const hit = cp < 0x110000 && IGNORABLE.test(String.fromCodePoint(cp));
    if (hit && start < 0) start = cp;
    if (!hit && start >= 0) {
      ranges.push([start, cp - 1]);
      start = -1;
    }
  }
  return ranges;
}

function sqlEscape(cp) {
  const hex = cp.toString(16).toUpperCase();
  return cp > 0xffff ? `\\U${hex.padStart(8, "0")}` : `\\u${hex.padStart(4, "0")}`;
}

export function defaultIgnorableSqlClass() {
  return defaultIgnorableRanges()
    .map(([a, b]) => (a === b ? sqlEscape(a) : `${sqlEscape(a)}-${sqlEscape(b)}`))
    .join("");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  process.stdout.write(`[${defaultIgnorableSqlClass()}]\n`);
}
