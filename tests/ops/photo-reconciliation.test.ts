import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { spawnSync } from "node:child_process";
import { it, expect } from "vitest";
import { makeTmpDir } from "../helpers/tmp-dir";

const studio = "aaaaaaaa-0000-4000-8000-000000000001";
const client = "bbbbbbbb-0000-4000-8000-000000000002";
const path = studio + "/" + client + "/";
function record(file: string, state = "active") {
  const pending = ["reserved", "purge"].includes(state);
  return { studio_id: studio, client_id: pending ? null : client, bytes: pending ? null : 3,
    storage_bucket: ["active", "archived"].includes(state) ? "treatment-images" : "client-identification-photos",
    storage_path: path + file, state };
}
const first = record("original.jpg");
function scratch() {
  const root = makeTmpDir("hone-inventory-");
  function put(row: typeof first, bytes = "abc") {
    const dest = join(root, row.storage_bucket, row.storage_path);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, bytes);
    return dest;
  }
  function run(rows: typeof first[], count = rows.length) {
    const result = spawnSync(process.execPath, ["scripts/ops/photo-recovery/reconcile.mjs", root], {
      env: { STUDIO_ID: studio }, encoding: "utf8", input: JSON.stringify({ studio, count, rows }),
    });
    for (const value of [studio, client, root, "original.jpg"]) expect(result.stdout + result.stderr).not.toContain(value);
    return { code: result.status, report: result.stdout ? JSON.parse(result.stdout) : null };
  }
  return { put, run };
}
it("counts archived files separately and accepts optional thumbnails", () => {
  const { put, run } = scratch();
  const rows = [first, record("old.jpg", "archived"), record("id.webp", "portrait")];
  for (const row of rows) put(row);
  put(record("old.thumb.webp"));
  expect(run([...rows, record("gone.webp", "purge")])).toMatchObject({
    code: 0, report: { consistent: true, active: 1, archived: 1, portrait: 1, thumbnails: 1 },
  });
});
it("blocks missing, wrong-size, unreferenced, pending and reserved bytes together", () => {
  const { put, run } = scratch();
  const purge = record("gone.webp", "purge");
  const reserved = record("upload.webp", "reserved");
  put(first, "xx");
  put(purge);
  put(reserved);
  put(record("unrelated.thumb.webp"));
  expect(run([first, purge, reserved, record("missing.jpg", "archived")])).toMatchObject({
    code: 2, report: { consistent: false, missing: 1, wrongSize: 1, unreferenced: 1, pendingDeletion: 1, reserved: 1 },
  });
});
it.each([
  [first, first], [{ ...first, studio_id: client }], [{ ...first, client_id: studio }],
  [{ ...first, storage_path: path + ".." }], [{ ...first, state: "unknown" }], [],
])("rejects inconsistent row sets %#", (...rows) => {
  expect(scratch().run(rows).code).toBe(1);
});
it("rejects truncated inventory", () => {
  expect(scratch().run([first], 2).code).toBe(1);
});
it("refuses a file belonging to another studio", () => {
  const { put, run } = scratch();
  put({ ...first, storage_path: client + "/" + client + "/b.jpg" });
  expect(run([first]).code).toBe(1);
});
it("refuses symlinks even when names and byte counts would match", () => {
  const { put, run } = scratch();
  const file = put(first);
  symlinkSync(file, file + ".link");
  expect(run([first, record("original.jpg.link")]).code).toBe(1);
});
