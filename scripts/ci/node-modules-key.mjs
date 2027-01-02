import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

const manifest = readFileSync("package.json", "utf8");
const lock = readFileSync("package-lock.json", "utf8");
const npmrc = existsSync(".npmrc") ? readFileSync(".npmrc", "utf8") : null;
const { RUNNER_OS, RUNNER_ARCH, ImageOS, ImageVersion, NODE_ENV } = process.env;
const npm = execFileSync("npm", ["--version"], { encoding: "utf8" }).trim();
const config = Object.entries(process.env).filter(([key]) => /^npm_config_/i.test(key)).sort();
const hash = createHash("sha256")
  .update(JSON.stringify([manifest, lock, npmrc, config, ImageOS, ImageVersion, NODE_ENV]))
  .digest("hex");
console.log(`key=modules-v1-${RUNNER_OS}-${RUNNER_ARCH}-${process.version}-${npm}-${hash}`);

const { scripts = {}, workspaces } = JSON.parse(manifest);
const rootHooks = ["preinstall", "install", "postinstall", "prepublish", "preprepare", "prepare", "postprepare"];
const replayable = new Set(["@sentry/cli@2.58.6", "core-js@3.49.0", "unrs-resolver@1.11.1"]);
const reusable = !workspaces && !existsSync("binding.gyp") && !existsSync("npm-shrinkwrap.json")
  && !rootHooks.some(hook => scripts[hook])
  && Object.entries(JSON.parse(lock).packages).every(([name, pkg]) => {
    if (!name || pkg.inBundle) return true;
    if (!pkg.integrity || !pkg.resolved?.startsWith("https://registry.npmjs.org/")) return false;
    if (!pkg.hasInstallScript || (pkg.os?.length === 1 && pkg.os[0] === "darwin")) return true;
    return replayable.has(`${name.slice("node_modules/".length)}@${pkg.version}`);
  });
console.log(`reusable=${reusable}`);
