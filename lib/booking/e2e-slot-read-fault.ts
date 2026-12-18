import "server-only";

export const E2E_SLOT_FAULT_SLUG_PREFIX = "e2e-slot-fault-";

function deployedEnvironmentSignal(env: NodeJS.ProcessEnv): string | null {
  if (env.VERCEL === "1") return "VERCEL";
  if (env.VERCEL_ENV) return `VERCEL_ENV=${env.VERCEL_ENV}`;
  if (env.AWS_REGION || env.AWS_EXECUTION_ENV) return "AWS";
  if (env.KUBERNETES_SERVICE_HOST) return "KUBERNETES";
  return null;
}

export function shouldFailSlotReadForSlug(
  slug: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (env.HONE_E2E_SLOT_READ_FAULT !== "1") return false;
  if (deployedEnvironmentSignal(env) !== null) return false;
  return slug.startsWith(E2E_SLOT_FAULT_SLUG_PREFIX);
}

export function assertSlotReadFaultNotRequestedInDeployment(
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (env.HONE_E2E_SLOT_READ_FAULT !== "1") return;
  const signal = deployedEnvironmentSignal(env);
  if (signal) {
    throw new Error(
      `HONE_E2E_SLOT_READ_FAULT must never be set in a deployed environment (${signal}).`,
    );
  }
}

export function throwIfSlotReadFaulted(
  slug: string,
  env: NodeJS.ProcessEnv = process.env,
): void {
  assertSlotReadFaultNotRequestedInDeployment(env);
  if (shouldFailSlotReadForSlug(slug, env)) {
    throw new Error("availability_read_failed: e2e slot read fault");
  }
}
