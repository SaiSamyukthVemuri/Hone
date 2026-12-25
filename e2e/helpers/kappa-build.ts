import { readFileSync } from "node:fs";
import path from "node:path";

export const onKappaBuild = readFileSync(path.join(__dirname, "../../next.config.ts"), "utf8").includes('KAPPA_OWNER_ACCEPTANCE: "true"');
