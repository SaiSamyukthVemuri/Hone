import { opendir, lstat } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const treatment = "treatment-images";
const portraits = "client-identification-photos";
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const check = ok => { if (!ok) throw new Error("Invalid recovery inventory"); };

function validatePath(key, studio) {
  const parts = key.split("/");
  check(parts.length === 3 && parts[0] === studio && uuid.test(parts[1]));
  check(/^[a-zA-Z0-9_.-]+$/.test(parts[2]) && ![".", ".."].includes(parts[2]));
  return parts[1];
}

async function* walk(root, depth = 0, prefix = "") {
  check((await lstat(root)).isDirectory());
  for await (const entry of await opendir(root)) {
    const path = join(root, entry.name);
    const key = prefix + entry.name;
    if (depth === 0) check([treatment, portraits].includes(entry.name));
    if (depth < 3) {
      check(entry.isDirectory());
      yield* walk(path, depth + 1, key + "/");
    } else {
      check(entry.isFile());
      const stat = await lstat(path);
      check(stat.isFile() && stat.nlink === 1);
      yield [key, stat.size];
    }
  }
}

// Read-only check of an already checksum-verified scratch restore. Never an import list.
export async function reconcile(root, inventory, studio) {
  check(uuid.test(studio) && studio === inventory.studio && Array.isArray(inventory.rows));
  check(inventory.count === inventory.rows.length && inventory.count > 0);
  const expected = new Map();
  const thumbs = new Set();
  const counts = { active: 0, archived: 0, portrait: 0, thumbnails: 0,
    missing: 0, wrongSize: 0, unreferenced: 0, pendingDeletion: 0, reserved: 0 };
  for (const row of inventory.rows) {
    const { studio_id, client_id, storage_bucket, storage_path, bytes, state } = row;
    check(studio_id === studio);
    const client = validatePath(storage_path, studio);
    const name = storage_bucket + "/" + storage_path;
    check(!expected.has(name));
    const queued = ["purge", "reserved"].includes(state);
    if (queued) check(client_id === null && bytes === null);
    else check(client_id === client && Number.isSafeInteger(bytes) && bytes > 0);
    if (state === "active" || state === "archived") {
      check(storage_bucket === treatment);
      const dot = name.lastIndexOf(".");
      if (dot > name.lastIndexOf("/") + 1) thumbs.add(name.slice(0, dot) + ".thumb.webp");
    } else check(storage_bucket === portraits && (state === "portrait" || queued));
    expected.set(name, { bytes, state, queued });
  }
  for await (const [name, size] of walk(root)) {
    validatePath(name.slice(name.indexOf("/") + 1), studio);
    const row = expected.get(name);
    if (!row) {
      if (thumbs.has(name) && size > 0) counts.thumbnails++;
      else counts.unreferenced++;
      continue;
    }
    expected.delete(name);
    if (row.queued) counts[row.state === "purge" ? "pendingDeletion" : "reserved"]++;
    else if (size !== row.bytes) counts.wrongSize++;
    else counts[row.state]++;
  }
  for (const row of expected.values()) if (!row.queued) counts.missing++;
  const matched = counts.active + counts.archived + counts.portrait;
  return { ...counts, consistent: matched > 0 && counts.missing + counts.wrongSize +
    counts.unreferenced + counts.pendingDeletion + counts.reserved === 0 };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    check(process.argv.length === 3);
    const chunks = [];
    let size = 0;
    for await (const chunk of process.stdin) {
      size += chunk.length;
      check(size <= 32 * 1024 * 1024);
      chunks.push(chunk);
    }
    const result = await reconcile(process.argv[2], JSON.parse(Buffer.concat(chunks).toString("utf8")), process.env.STUDIO_ID);
    console.log(JSON.stringify(result));
    if (!result.consistent) process.exitCode = 2;
  } catch {
    console.error("Recovery comparison failed. Keep scratch output isolated.");
    process.exitCode = 1;
  }
}
