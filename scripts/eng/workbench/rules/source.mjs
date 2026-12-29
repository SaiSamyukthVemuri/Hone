import { readdirSync, realpathSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const roots = ["app", "components", "lib"];
const isSource = path => /\.tsx?$/.test(path);

export function sourceFiles(paths) {
  if (!Array.isArray(paths)) throw new Error("Expected a list of source files");
  const selected = paths.length ? paths : roots.flatMap(root =>
    readdirSync(root, { recursive: true, withFileTypes: true })
      .filter(entry => !entry.isDirectory() && isSource(entry.name))
      .map(entry => relative(".", join(entry.parentPath, entry.name)).replaceAll("\\", "/"))
  );
  if (!selected.length) throw new Error("No Hone TypeScript files found");
  const files = [...new Set(selected)].sort();
  for (const file of files) {
    if (typeof file !== "string" || !roots.includes(file.split("/")[0]) || !isSource(file) ||
        /[\\\x00-\x1f]/.test(file) || file.split("/").some(part => ["", ".", ".."].includes(part)) ||
        realpathSync(file) !== resolve(file) || !statSync(file).isFile()) {
      throw new Error("Expected a repository-relative .ts or .tsx source under app/, components/ or lib/");
    }
  }
  return files;
}
