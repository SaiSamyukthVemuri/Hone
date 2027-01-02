export function observe(lines: string[]): {
  skillRead: boolean;
  codeEdits: number;
  checksEver: string[];
  checksAfterLastEdit: string[];
};
