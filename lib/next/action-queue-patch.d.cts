type WebpackConfig = { module: { rules: unknown[] } };

export const TARGET: RegExp;
export function patchActionQueue(source: string): string;
export function withActionQueuePatch<T extends WebpackConfig>(config: T, options: { isServer: boolean }): T;
