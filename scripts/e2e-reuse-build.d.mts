export const STAMP_FILE: string;
export const SERVER_ENV_SOURCES: string[];
export function isServerEnvSource(path: string): boolean;
export function isAppInput(path: string): boolean;
export function buildEnvFingerprint(outerEnv: Record<string, string | undefined>): Array<[string, string]>;
export function usesDefaultConfig(command: string[]): boolean;
export function appInputKey(input: {
  files: string[];
  readFile: (path: string) => Buffer | null;
  envFingerprint: Array<[string, string]>;
  nodeVersion: string;
  nextVersion: string;
}): string;
export function decide(input: {
  stamp: { key: string; buildId: string } | null;
  key: string;
  buildId: string | null;
}): { reuse: boolean; why: string };
export const UNTRACKED_BUILD_INPUTS: string[];
export function isEnvFile(name: string): boolean;
