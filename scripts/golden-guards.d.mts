export declare const REPO_ROOT: string;
export declare const BASELINE_PATH: string;
export declare const MARKERS: { suppression: RegExp; skip: RegExp; focus: RegExp };
export declare const BYPASS: RegExp;
export declare const PROTECTED: string[];
export type Counts = Record<string, number>;
export interface Scan { suppression: Counts; skip: Counts; focus: Counts; bypass: Counts; protected: Record<string, string | null> }
export declare function zeroToleranceFiles(): string[];
export declare function scan(root?: string): Scan;
export declare function guardProblems(root?: string): string[];
export declare function record(root?: string): string[];
