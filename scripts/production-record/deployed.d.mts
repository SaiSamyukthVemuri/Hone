// Types for the canonical guard and the refresh tests; the module is plain .mjs.
export const ROOT: string;
export const NON_SHIPPING_ROOTS: ReadonlyArray<readonly [RegExp, string]>;
export function productionBuildScripts(root?: string): string[];
export const PRODUCTION_BUILD_SCRIPTS: readonly string[];
export function nonShippingReason(file: string): string | null;
export function isDeployed(file: string): boolean;
export function mergeChanges(files: readonly string[]): { runtime: boolean; migrations: string[] };
