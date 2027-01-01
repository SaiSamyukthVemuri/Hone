export function planPublishDay(input: {
  day: string;
  today: string;
  pending: boolean;
  pages: string;
  migration: string;
}): { hold: string; pages: string; migration: string };

export function planPrivacyDay(input: {
  day: string;
  today: string;
  pending: boolean;
  pages: string;
  migration: string;
  rollback: string;
}): { hold: string; pages: string; migration: string; rollback: string };

export function correctionMissing(pages: readonly { name: string; main: string; kept: string }[]): string | null;

export function onlyTheDayDiffers(files: readonly { file: string; tested: string; now: string }[]): string | null;
export function privacyDayProblem(input: { today: string; pages: string; migration: string }): string | null;
