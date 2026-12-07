import "server-only";

function deployedEnvironmentSignal(env: NodeJS.ProcessEnv): string | null {
  if (env.VERCEL === "1") return "VERCEL";
  if (env.VERCEL_ENV) return `VERCEL_ENV=${env.VERCEL_ENV}`;
  if (env.AWS_REGION || env.AWS_EXECUTION_ENV) return "AWS";
  if (env.KUBERNETES_SERVICE_HOST) return "KUBERNETES";
  return null;
}

export function isE2eRouteFaultEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (env.HONE_E2E_ROUTE_FAULT !== "1") return false;
  return deployedEnvironmentSignal(env) === null;
}

export function assertRouteFaultNotRequestedInDeployment(
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (env.HONE_E2E_ROUTE_FAULT !== "1") return;
  const signal = deployedEnvironmentSignal(env);
  if (signal) {
    throw new Error(
      `HONE_E2E_ROUTE_FAULT must never be set in a deployed environment (${signal}).`,
    );
  }
}

export const E2E_ROUTE_FAULT_CASES = [
  "ok",
  "server-throw",
  "client-throw",
  "once",
  "redirect",
  "not-found",
  "unmarked-throw",
] as const;

export type E2eRouteFaultCase = (typeof E2E_ROUTE_FAULT_CASES)[number];

export function asRouteFaultCase(value: string): E2eRouteFaultCase | null {
  return (E2E_ROUTE_FAULT_CASES as ReadonlyArray<string>).includes(value)
    ? (value as E2eRouteFaultCase)
    : null;
}

export const E2E_ROUTE_FAULT_CANARY =
  'relation "clients" does not exist [HONE-LEAK-CANARY-9f3c1d]';

export const E2E_ROUTE_FAULT_UNMARKED_MESSAGE =
  "Failed to load fault fixture: unmarked harness failure";

const failedOnceTokens = new Set<string>();

export function shouldFailOnceForToken(token: string): boolean {
  if (failedOnceTokens.has(token)) return false;
  failedOnceTokens.add(token);
  return true;
}
