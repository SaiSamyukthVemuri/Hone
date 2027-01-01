import { execFileSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmdirSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Constraint: capture Git output without requiring socket pipes in a managed workspace.
export function gitOutput(args, cwd = process.cwd()) {
  const dir = mkdtempSync(join(tmpdir(), "hone-git-"));
  const file = join(dir, "stdout");
  try {
    const fd = openSync(file, "wx", 0o600);
    try {
      execFileSync("git", args, { cwd, stdio: ["ignore", fd, "inherit"] });
    } finally {
      closeSync(fd);
    }
    return readFileSync(file, "utf8");
  } finally {
    try {
      unlinkSync(file);
    } finally {
      rmdirSync(dir);
    }
  }
}
