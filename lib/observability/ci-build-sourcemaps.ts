// CI-BUILD-8GB. A `next build` inside GitHub Actions generates no source maps.
//
// Source maps exist only to be uploaded to Sentry, and a GitHub Actions build
// uploads nothing: CI holds no Sentry token, and nothing built there is
// deployed (Vercel builds production itself). Generating them anyway is what
// made the CI build peak at ~8.2 GB of system memory at 2 vCPU, which kills a
// private-repo runner (8 GB). With source maps off, the same build peaked at
// 5.3-5.8 GB and finished in 160-216 s instead of 310-330 s (build probe,
// 2026-12-06, branch ci/private-run-measure).
//
// Only source maps are switched off. The Sentry build plugin still runs, so the
// browser lanes test the same instrumented app that is deployed.
//
// The trigger is GITHUB_ACTIONS, which GitHub sets on its runners, and never
// VERCEL, which every Vercel build sets: a Vercel build keeps its source maps
// even if GITHUB_ACTIONS were somehow present.
//
// Node-safe on purpose (no "server-only"): next.config.ts imports it.

type BuildEnv = Readonly<Record<string, string | undefined>>;

/** True only for a build running in GitHub Actions that is not a Vercel build. */
export function ciBuildSkipsSourcemaps(env: BuildEnv): boolean {
  return env.GITHUB_ACTIONS === "true" && !env.VERCEL;
}
