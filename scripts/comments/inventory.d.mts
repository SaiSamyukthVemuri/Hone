import type { Comment } from "./census.mjs";

export type Block = { file: string; frozen: boolean; parts: Comment[] };
export declare function applyDeletions(root: string, blocks: Block[]): number;
