const NANP_E164 = /^\+1([2-9]\d{2})([2-9]\d{2})(\d{4})$/;

export function formatSmsSenderNumber(e164: string): string | null {
  const m = NANP_E164.exec(e164.trim());
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : null;
}
