import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { it, expect } from "vitest";
import { makeTmpDir } from "../helpers/tmp-dir";
// @ts-expect-error The operator scripts run directly in Node.
import { backup, checkSnapshots } from "../../scripts/ops/photo-recovery/worker.mjs";
// @ts-expect-error The operator scripts run directly in Node.
import { stageRecovery } from "../../scripts/ops/photo-recovery/index.mjs";

const studio = "aaaaaaaa-0000-4000-8000-000000000001";
const other = "bbbbbbbb-0000-4000-8000-000000000002";
const client = "cccccccc-0000-4000-8000-000000000003";
const key = studio + "/" + client + "/a.webp";
const primary = "treatment-images";
const portrait = "client-identification-photos";
const project = "x".repeat(20);
const target = { Bucket: "isolated-vault", ExpectedBucketOwner: "123456789012",
  keyArn: "arn:aws:kms:ca-central-1:123456789012:key/" + studio };
type Request = { Bucket: string; Key: string; VersionId?: string; ContinuationToken?: string;
  ExpectedBucketOwner?: string; Body: Buffer; ChecksumSHA256: string; IfNoneMatch: string;
  ServerSideEncryption: string; SSEKMSKeyId: string };

function fake(fault = "") {
  const saved = new Map<string, Request>();
  let lists = 0;
  let revision = 1;
  const body = (data: Buffer) => ({ ContentLength: data.length, Body: { transformToByteArray: () => data } });
  const source = async (op: string, req: Request) => {
    const a = req.Bucket === primary;
    const etag = a ? "t" + revision : "p1";
    if (op === "ListObjectsV2") {
      lists++;
      const page = req.ContinuationToken;
      const name = page ? other + "/" + client + "/other.png" : key;
      if (fault === "empty") return { IsTruncated: false, Contents: [] };
      return { IsTruncated: a && (!page || fault === "loop"),
        NextContinuationToken: a && (!page || fault === "loop") ? "next" : undefined,
        Contents: [{ Key: fault === "unsafe" ? key + "/../x" : name, Size: 2,
          ETag: lists > 3 && fault === "drift" ? "changed" : etag, LastModified: new Date(0) }] };
    }
    expect(op).toBe("GetObject");
    return { ...body(Buffer.from(etag)), ETag: fault === "race" ? "changed" : etag };
  };
  const vault = async (op: string, req: Request) => {
    expect(req.Bucket).toBe(target.Bucket);
    expect(req.ExpectedBucketOwner).toBe(target.ExpectedBucketOwner);
    if (op === "GetBucketVersioning") return { Status: fault === "unversioned" ? "Suspended" : "Enabled" };
    if (op === "GetPublicAccessBlock") return { PublicAccessBlockConfiguration: {
      BlockPublicAcls: true, IgnorePublicAcls: true, BlockPublicPolicy: true, RestrictPublicBuckets: fault !== "public" } };
    const existing = saved.get(req.Key);
    if (op === "PutObject") {
      expect(existing).toBeUndefined();
      expect(req.IfNoneMatch).toBe("*");
      expect(req.ServerSideEncryption).toBe("aws:kms");
      expect(req.SSEKMSKeyId).toBe(target.keyArn);
      expect(req.ChecksumSHA256).toBe(createHash("sha256").update(req.Body).digest("base64"));
      if (fault === "partial" && saved.size === 1) throw new Error("write failed");
      const VersionId = "v" + saved.size;
      saved.set(req.Key, { ...req, VersionId });
      return { VersionId: fault === "null-version" ? "null" : VersionId,
        ChecksumSHA256: fault === "bad-checksum" ? "wrong" : req.ChecksumSHA256 };
    }
    if (!existing) throw { name: "NotFound", $metadata: { httpStatusCode: fault === "denied" ? 403 : 404 } };
    if (op === "HeadObject") return { ...existing, ContentLength: existing.Body.length };
    expect(op).toBe("GetObject");
    expect(req.VersionId).toBe(existing.VersionId);
    return body(existing.Body);
  };
  const options = { source, vault, target, project, portraits: true };
  return { saved, options, change: () => { revision++; } };
}

it("recovers only the selected studio from an earlier snapshot, including its portrait", async () => {
  const { saved, options, change } = fake();
  const receipt = await backup(options);
  expect(receipt).toMatchObject({ copied: 3, count: 3 });
  expect((await backup(options)).copied).toBe(0);
  change();
  expect((await backup(options)).copied).toBe(2);
  expect([...saved.keys()].some(k => k.includes(studio))).toBe(false);
  const out = join(makeTmpDir("hone-recovery-"), "scratch");
  expect(await stageRecovery({ ...options, receipt, studio }, out)).toBe(2);
  expect(readFileSync(join(out, "verified", primary, key), "utf8")).toBe("t1");
  expect(readFileSync(join(out, "verified", portrait, key), "utf8")).toBe("p1");
  expect(existsSync(join(out, "verified", primary, other))).toBe(false);
  await expect(stageRecovery({ ...options, receipt, studio }, out)).rejects.toThrow();
});

it.each(["loop", "unsafe", "empty", "drift", "race", "unversioned", "public", "partial", "denied", "null-version", "bad-checksum"])(
  "does not publish a snapshot on %s", async fault => {
    const { saved, options } = fake(fault);
    await expect(backup(options)).rejects.toBeDefined();
    expect([...saved.keys()].filter(k => k.startsWith("snapshots/"))).toEqual([]);
  });

it.each(["manifest", "data", "studio", "project"])("rejects a wrong or damaged %s before promotion", async fault => {
  const { saved, options } = fake();
  const receipt = await backup(options);
  const out = join(makeTmpDir("hone-recovery-"), "scratch");
  if (fault === "manifest") saved.get(receipt.Key)!.Body[0] ^= 1;
  if (fault === "data") [...saved.values()][0].Body[0] ^= 1;
  await expect(stageRecovery({ ...options, receipt, studio: fault === "studio" ? client : studio,
    project: fault === "project" ? "y".repeat(20) : project }, out)).rejects.toThrow();
  expect(existsSync(join(out, "verified"))).toBe(false);
});

async function monitorFixture(fault = "") {
  const { saved, options } = fake();
  const now = Date.parse("2026-12-26T15:00:00Z");
  const run = (minutes: number) => backup({ ...options, now: () => new Date(now - minutes * 60000) });
  await run(120);
  if (fault !== "one") await run(60);
  const keys = [...saved.keys()].filter(k => k.startsWith("snapshots/"));
  const vault = async (op: string, req: Request & { Prefix?: string; StartAfter?: string }) => {
    expect(req.ExpectedBucketOwner).toBe(target.ExpectedBucketOwner);
    if (op === "ListObjectsV2") {
      expect(req.Prefix).toBe("snapshots/v1/");
      return { IsTruncated: fault === "truncated", Contents: keys.filter(k => k > req.StartAfter!).map(Key => ({ Key })) };
    }
    if (op !== "GetObject") {
      expect(["GetBucketVersioning", "GetPublicAccessBlock"]).toContain(op);
      return options.vault(op, req);
    }
    expect(req.Key).toMatch(/^snapshots\/v1\//);
    const item = saved.get(req.Key)!;
    const m = JSON.parse(item.Body.toString());
    if (req.Key === keys[1]) {
      if (fault === "replaced") m.entries[0].key = key.replace("a.webp", "other.webp");
      if (fault === "duplicate") m.entries.push(m.entries[0]);
      if (fault === "bucket") m.selected.pop();
      if (fault === "foreign") m.project = "y".repeat(20);
      if (fault === "timestamp") m.finished = new Date(now + 60000).toISOString();
    }
    const bytes = Buffer.from(JSON.stringify(m));
    return {
      ...item, ContentLength: bytes.length, Body: { transformToByteArray: () => bytes },
      VersionId: fault === "unversioned" ? "null" : item.VersionId,
      SSEKMSKeyId: fault === "key" ? "wrong" : item.SSEKMSKeyId,
      ChecksumSHA256: fault === "corrupt" ? "bad" : createHash("sha256").update(bytes).digest("base64"),
    };
  };
  return (offset = 0) => checkSnapshots({ project, target, portraits: true, vault, now: now + offset });
}

it("measures age from capture with a strict 90-minute limit and exposes only counts", async () => {
  const check = await monitorFixture();
  expect(await check(30 * 60000 - 1)).toEqual({ count: 3, removed: 0, healthy: true, ageMinutes: 89 });
  expect(await check(30 * 60000)).toEqual({ count: 3, removed: 0, healthy: false, ageMinutes: 90 });
});

it("alerts on a missing path even when a new upload leaves the total unchanged", async () => {
  const check = await monitorFixture("replaced");
  expect(await check()).toEqual({ count: 3, removed: 1, healthy: false, ageMinutes: 60 });
});

it.each(["one", "truncated", "duplicate", "bucket", "foreign", "timestamp", "key", "unversioned", "corrupt"])(
  "fails closed on %s snapshot evidence", async fault => {
    const check = await monitorFixture(fault);
    await expect(check()).rejects.toThrow("Photo recovery verification failed");
  },
);
