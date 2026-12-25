export function planPublishDay(input: {
  day: string;
  today: string;
  pending: boolean;
  pages: string;
  migration: string | null;
}): { hold: string; pages: string; migration: string | null };
