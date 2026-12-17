export type Anchor =
  | { kind: "sql-fn"; name: string }
  | { kind: "sql-check"; constraint: string; table: string; column: string }
  | { kind: "ts-decl"; file: string; name: string };
export interface GoldenPath {
  id: string;
  title: string;
  owners: RegExp[];
  lane: "browser" | "payment";
  e2e: string;
  model: string;
  surface: Anchor[];
  dbWrites: string | null;
  fuzz: string;
}
export interface ConceptOwner {
  name: string;
  owner: string;
  retired?: string[];
  recorded?: string[];
}
export declare const REPO_ROOT: string;
export declare const LOCK_PATH: string;
export declare const GOLDEN_PATHS: GoldenPath[];
export declare const CONCEPT_OWNERS: ConceptOwner[];
export declare function goldenPathsFor(files: string[], opts?: { paths?: GoldenPath[]; codeOnly?: boolean; root?: string }): string[];
export declare function latestSqlFunction(name: string, root?: string): { file: string; text: string } | null;
export declare function latestCheckValues(anchor: { constraint: string; table: string; column?: string }, root?: string): { file: string; values: string[] } | null;
export declare function tsDeclaration(file: string, name: string, root?: string): Promise<string | null>;
export declare function resolveAnchor(anchor: Anchor, root?: string): Promise<{ where: string; text: string } | null>;
export declare function anchorLabel(anchor: Anchor): string;
export declare function modelHash(p: GoldenPath, root?: string): string;
export declare function surfaceOf(p: GoldenPath, root?: string): Promise<{ anchors: Record<string, string>; missing: string[] }>;
export declare function driftProblems(root?: string): Promise<string[]>;
export declare function writeLock(root?: string): Promise<string[]>;
