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

export function assertE2eFakeGoogleAllowed(
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (env.HONE_E2E_FAKE_GOOGLE !== "1") {
    throw new Error("Fake Google is not enabled (HONE_E2E_FAKE_GOOGLE !== '1').");
  }
  if (!isValidE2eRunId(env.HONE_E2E_RUN_ID)) {
    throw new Error("Fake Google requires a valid HONE_E2E_RUN_ID.");
  }
  const signal = deployedEnvironmentSignal(env);
  if (signal) {
    throw new Error(`Fake Google cannot run in a deployed environment (${signal}).`);
  }
}

export function isE2eFakeGoogleEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  try {
    assertE2eFakeGoogleAllowed(env);
    return true;
  } catch {
    return false;
  }
}

export function assertFakeGoogleNotRequestedInDeployment(
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (env.HONE_E2E_FAKE_GOOGLE !== "1") return;
  const signal = deployedEnvironmentSignal(env);
  if (signal) {
    throw new Error(
      `HONE_E2E_FAKE_GOOGLE must never be set in a deployed environment (${signal}).`,
    );
  }
}
