type BuildEnv = Readonly<Record<string, string | undefined>>;

export function ciBuildSkipsSourcemaps(env: BuildEnv): boolean {
  return env.GITHUB_ACTIONS === "true" && !env.VERCEL;
}
