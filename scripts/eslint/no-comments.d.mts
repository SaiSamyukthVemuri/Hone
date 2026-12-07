import type { AST, ESLint, Rule } from "eslint";

export declare const ALLOWED_COMMENT: RegExp;
export declare const CONSTRAINT_LINE: RegExp;
export declare function commentAllowed(comment: AST.Token | { type: string; value: string }, filename: string): boolean;
export declare const noComments: Rule.RuleModule;
export declare const commentsPlugin: ESLint.Plugin;
