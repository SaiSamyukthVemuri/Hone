const environment = process.env.HONE_SENTRY_ENVIRONMENT;

export const sentryEnvironmentOptions =
  environment === "kappa" || environment === "vercel-production" ? { environment } : {};
