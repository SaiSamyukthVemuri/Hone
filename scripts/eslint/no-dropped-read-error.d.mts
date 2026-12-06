import type { ESLint, Rule } from "eslint";

export declare const noDroppedReadError: Rule.RuleModule;
export declare const readsPlugin: ESLint.Plugin;
export type ReadRecord = Record<string, string[]>;
export declare function pruneRecorded(recorded: ReadRecord, stale: { file: string; site: string }[]): ReadRecord;
