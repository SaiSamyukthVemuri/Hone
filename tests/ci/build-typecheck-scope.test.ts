import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import nextConfig from "../../next.config";

const ROOT = path.resolve(__dirname, "../..");
const read = (p: string) => readFileSync(path.join(ROOT, p), "utf8");

const TOOLING_DIR = /^(?:tests|e2e|e2e-[^/]+|scripts|preview)\//;
const TOOLING_ROOT_FILE = /^(?:playwright|vitest)(?:\.[\w-]+)*\.config\.ts$/;
const isTooling = (p: string) => TOOLING_DIR.test(p) || TOOLING_ROOT_FILE.test(p);

function parse(configPath: string) {
  const { config, error } = ts.readConfigFile(path.join(ROOT, configPath), ts.sys.readFile);
  if (error) throw new Error(ts.flattenDiagnosticMessageText(error.messageText, " "));
  const parsed = ts.parseJsonConfigFileContent(config, ts.sys, ROOT, undefined, path.join(ROOT, configPath));
  expect(parsed.errors, configPath).toEqual([]);
  return { own: config, raw: parsed.raw, options: parsed.options, files: new Set(parsed.fileNames.map((f) => path.relative(ROOT, f))) };
}

const sources = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
  cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024,
}).split("\0")
  .filter((p) => /\.[mc]?tsx?$/.test(p) && !/\.d\.[mc]ts$/.test(p)) // a .d.mts is read with the .mjs it describes
  .filter((p) => existsSync(path.join(ROOT, p)));

const buildConfigPath = nextConfig.typescript?.tsconfigPath ?? "tsconfig.json";
const build = parse(buildConfigPath);
const full = parse("tsconfig.json");

describe("the build type-checks the app and only the app", () => {
  it("next build uses the scoped config and still stops on type errors", () => {
    expect(buildConfigPath).toBe("tsconfig.build.json");
    expect(nextConfig.typescript?.ignoreBuildErrors ?? false).toBe(false);
  });

  it("covers app, lib, components and every other file that is not test or tool code", () => {
    const expected = sources.filter((p) => !isTooling(p));
    for (const dir of ["app/", "lib/", "components/"]) {
      expect(expected.filter((p) => p.startsWith(dir)).length, dir).toBeGreaterThan(100);
    }
    expect(expected).toEqual(expect.arrayContaining(["middleware.ts", "instrumentation.ts", "next.config.ts"]));
    expect(expected.filter((p) => !build.files.has(p)), "left out of the build type-check").toEqual([]);
  });

  it("leaves out tests, browser specs, scripts and test runner configs", () => {
    expect(sources.filter(isTooling).length).toBeGreaterThan(1000);
    expect([...build.files].filter(isTooling), "test or tool files in the build type-check").toEqual([]);
  });

  it("no file it covers imports test or tool code, which would pull that code back in", () => {
    const pulled: string[] = [];
    for (const file of build.files) {
      if (!sources.includes(file)) continue;
      for (const { fileName: spec } of ts.preProcessFile(read(file)).importedFiles) {
        const target = spec.startsWith("@/")
          ? path.posix.normalize(spec.slice(2))
          : spec.startsWith(".") ? path.posix.join(path.posix.dirname(file), spec) : null;
        if (target && isTooling(`${target}/`)) pulled.push(`${file} -> ${spec}`);
      }
    }
    expect(pulled).toEqual([]);
  });

  it("checks as strictly as the full typecheck", () => {
    const { configFilePath: _b, ...buildOptions } = build.options;
    const { configFilePath: _f, ...fullOptions } = full.options;
    expect(buildOptions).toEqual(fullOptions);
  });

  // next build writes missing settings into the config file it is given; a tracked file must not change during a build.
  it("already has what next build would otherwise write into it", () => {
    expect(build.raw.include).toContain(".next/types/**/*.ts");
    expect(build.raw.exclude).toContain("node_modules");
    expect(build.own.compilerOptions?.plugins).toEqual([{ name: "next" }]);
  });
});

describe("the full typecheck still covers the whole tree", () => {
  it("includes every TypeScript file in the repository", () => {
    expect(sources.filter((p) => !full.files.has(p)), "not type-checked by npm run typecheck").toEqual([]);
  });

  it("npm run typecheck runs tsc on tsconfig.json, and CI runs it on pull requests and nightly", () => {
    expect(JSON.parse(read("package.json")).scripts.typecheck).toBe("tsc --noEmit");
    const ci = read(".github/workflows/ci.yml");
    const validate = ci.slice(ci.indexOf("\n  validate:"), ci.indexOf("\n  records-preflight:"));
    expect(validate).toMatch(/\n {6}- name: Typecheck\n {8}run: npm run typecheck\n/);
    expect(read(".github/workflows/nightly.yml")).toMatch(/command: "NODE_OPTIONS=--max-old-space-size=\d+ npm run typecheck && /);
  });
});
