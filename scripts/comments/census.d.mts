export type Comment = {
  file: string;
  line: number;
  endLine: number;
  kind: "line" | "block";
  start: number;
  end: number;
  spanStart: number;
  spanEnd: number;
  spanLine: number;
  spanEndLine: number;
  wholeLine: boolean;
  jsxWrapped: boolean;
  exempt: "directive" | "license" | "type" | null;
  frozen: boolean;
  text: string;
};
export type Counts = Record<string, number>;

export declare const BASELINE_PATH: string;
export declare function listSourceFiles(root: string): string[];
export declare function fileComments(path: string, code: string): Comment[];
export declare function census(
  root: string,
  files?: string[],
): Promise<{ files: string[]; comments: Comment[]; failures: { file: string; error: string }[] }>;
export declare function countsByFile(comments: Comment[]): Counts;
export declare function readBaseline(root: string): Counts;
export declare function ratchetViolations(
  counts: Counts,
  baseline: Counts,
): { grown: { file: string; count: number; allowed: number }[]; stale: { file: string; count: number; allowed: number }[] };
export declare function deleteComments(code: string, comments: Comment[]): string;
export declare function significantTokens(path: string, code: string): string[];
export declare function firstDifference(
  path: string,
  before: string,
  after: string,
): { index: number; before: string | null; after: string | null } | null;
export declare function commentSource(c: Comment): string;
