import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, readlinkSync } from "node:fs";

const hash = createHash("sha256");
function visit(file) {
  if (file === "node_modules/.hone-digest") return;
  const stat = lstatSync(file);
  hash.update(JSON.stringify([file, stat.mode, stat.isDirectory() ? 0 : stat.size]));
  if (stat.isDirectory()) {
    for (const child of readdirSync(file).sort()) visit(`${file}/${child}`);
  } else if (stat.isSymbolicLink()) {
    hash.update(readlinkSync(file));
  } else {
    hash.update(readFileSync(file));
  }
}
visit("node_modules");
console.log(hash.digest("hex"));
