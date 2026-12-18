const FORMULA_TRIGGER = /^[=+\-@\t\r]/;

export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  let s: string;
  let textOrigin: boolean;
  if (typeof value === "string") {
    s = value;
    textOrigin = true;
  } else if (typeof value === "object") {
    s = JSON.stringify(value);
    textOrigin = true;
  } else {
    s = String(value);
    textOrigin = false;
  }
  if (textOrigin && FORMULA_TRIGGER.test(s)) {
    s = `'${s}`;
  }
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function rowsToCsv(
  headers: ReadonlyArray<string>,
  rows: ReadonlyArray<Record<string, unknown>>,
): string {
  const lines = [headers.map(csvCell).join(",")];
  for (const row of rows) {
    lines.push(headers.map((h) => csvCell(row[h])).join(","));
  }
  return `${lines.join("\n")}\n`;
}
