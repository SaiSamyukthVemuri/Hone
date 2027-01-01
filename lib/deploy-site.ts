export type DeploySite = "live" | "kappa";

const SITES: Readonly<Record<string, DeploySite>> = {
  prj_pJUjs6ImP01FBPqrZyiJRpbpJ2mk: "live",
  prj_9hobrfstLFazRbAr1sGHsfiJLlZl: "kappa",
};

// Constraint: both sites build for Vercel's production target, so only the project tells them apart.
export function deploySite(projectId = process.env.VERCEL_PROJECT_ID): DeploySite | null {
  return SITES[projectId ?? ""] ?? null;
}
