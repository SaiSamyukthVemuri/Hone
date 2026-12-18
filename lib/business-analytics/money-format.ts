const group =(digits: string): string => digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");

export function formatExact(cents: number): string {
  const abs = Math.abs(cents);
  const dollars = Math.trunc(abs / 100);
  return `${cents < 0 ? "-" : ""}$${group(String(dollars))}.${String(abs % 100).padStart(2, "0")}`;
}

export function formatWhole(cents: number): string {
  const abs = Math.abs(cents);
  const dollars = Math.trunc(abs / 100) + (abs % 100 >= 50 ? 1 : 0);
  return `${cents < 0 && dollars !== 0 ? "-" : ""}$${group(String(dollars))}`;
}
