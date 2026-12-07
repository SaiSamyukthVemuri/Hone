export const BULLET = "• ";

type Edit = { value: string; cursor: number };

function lineStart(value: string, pos: number): number {
  const nl = value.lastIndexOf("\n", pos - 1);
  return nl === -1 ? 0 : nl + 1;
}

function currentLine(value: string, pos: number): { ls: number; le: number; line: string } {
  const ls = lineStart(value, pos);
  let le = value.indexOf("\n", pos);
  if (le === -1) le = value.length;
  return { ls, le, line: value.slice(ls, le) };
}

export function insertBullet(
  value: string,
  selStart: number,
  maxLength: number,
): Edit | null {
  const ls = lineStart(value, selStart);
  if (value.startsWith(BULLET, ls)) return null;
  if (value.length + BULLET.length > maxLength) return null;
  return {
    value: value.slice(0, ls) + BULLET + value.slice(ls),
    cursor: selStart + BULLET.length, // cursor moves with the inserted text
  };
}

export function bulletEnter(
  value: string,
  selStart: number,
  maxLength: number,
): Edit | null {
  const { ls, le, line } = currentLine(value, selStart);
  if (!line.startsWith(BULLET)) return null;
  if (line === BULLET) {
    return { value: value.slice(0, ls) + value.slice(le), cursor: ls };
  }
  if (value.length + 1 + BULLET.length > maxLength) return null;
  return {
    value: value.slice(0, selStart) + "\n" + BULLET + value.slice(selStart),
    cursor: selStart + 1 + BULLET.length,
  };
}

export function bulletBackspace(value: string, selStart: number): Edit | null {
  const { ls, le, line } = currentLine(value, selStart);
  if (line === BULLET && selStart === ls + BULLET.length) {
    return { value: value.slice(0, ls) + value.slice(le), cursor: ls };
  }
  return null;
}
