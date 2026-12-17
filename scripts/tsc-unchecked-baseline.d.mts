export type UncheckedRecord = Record<string, Record<string, number>>;
export type CountChange = { file: string; code: string; recorded: number; now: number };

export declare const REPO_ROOT: string;
export declare const BASELINE_REL: string;
export declare const TSCONFIG_REL: string;
export declare function parseTscOutput(text: string): { record: UncheckedRecord; unparsed: string[] };
export declare function compareBaseline(recorded: UncheckedRecord, current: UncheckedRecord): { grew: CountChange[]; shrank: CountChange[]; ok: boolean };
export declare function totals(record: UncheckedRecord): { errors: number; files: number; keys: number };
export declare function serializeBaseline(record: UncheckedRecord): string;
