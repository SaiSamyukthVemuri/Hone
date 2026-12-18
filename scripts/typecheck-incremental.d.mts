export function buildInfoDir(env?: Record<string, string | undefined>): string;
export function buildInfoPath(root: string, env?: Record<string, string | undefined>): string;
export function tscArgs(buildInfoFile: string, extra?: string[]): string[];
export function commandFor(
  buildInfoFile: string,
  env?: Record<string, string | undefined>,
  extra?: string[],
): { cmd: string; args: string[] };
export function isMainModule(moduleUrl: string, argv1: string | undefined): boolean;
