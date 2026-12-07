import "server-only";

export function isValidE2eRunId(runId: string | undefined | null): boolean {
  return typeof runId === "string" && /^[a-z0-9][a-z0-9-]{7,63}$/i.test(runId);
}

function deployedEnvironmentSignal(env: NodeJS.ProcessEnv): string | null {
  if (env.VERCEL === "1") return "VERCEL";
  if (env.VERCEL_ENV) return `VERCEL_ENV=${env.VERCEL_ENV}`;
  if (env.AWS_REGION || env.AWS_EXECUTION_ENV) return "AWS";
  if (env.KUBERNETES_SERVICE_HOST) return "KUBERNETES";
  return null;
}

export function isDeployedRuntime(env: NodeJS.ProcessEnv = process.env): boolean {
  return deployedEnvironmentSignal(env) !== null;
}

export function assertE2eFakeStripeAllowed(
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (env.HONE_E2E_FAKE_STRIPE !== "1") {
    throw new Error("Fake Stripe is not enabled (HONE_E2E_FAKE_STRIPE !== '1').");
  }
  if (!isValidE2eRunId(env.HONE_E2E_RUN_ID)) {
    throw new Error("Fake Stripe requires a valid HONE_E2E_RUN_ID.");
  }
  const signal = deployedEnvironmentSignal(env);
  if (signal) {
    throw new Error(`Fake Stripe cannot run in a deployed environment (${signal}).`);
  }
}

export function isE2eFakeStripeEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  try {
    assertE2eFakeStripeAllowed(env);
    return true;
  } catch {
    return false;
  }
}

// Security: fail loud if the fake processor is requested in a deployed environment.
export function assertFakeStripeNotRequestedInDeployment(
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (env.HONE_E2E_FAKE_STRIPE !== "1") return;
  const signal = deployedEnvironmentSignal(env);
  if (signal) {
    throw new Error(
      `HONE_E2E_FAKE_STRIPE must never be set in a deployed environment (${signal}).`,
    );
  }
}
