import { createHash, randomUUID } from "node:crypto";

const buckets = ["treatment-images", "client-identification-photos"];
const hash = value => createHash("sha256").update(value).digest("base64url");
const checksum = value => createHash("sha256").update(value).digest("base64");
const valid = condition => { if (!condition) throw new Error("Photo recovery verification failed"); };
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const version = id => typeof id === "string" && id.length > 0 && id !== "null";
const maxPhoto = 32 * 1024 * 1024;

function checkPath(key) {
  const parts = key.split("/");
  valid(uuid.test(parts[0]) && uuid.test(parts[1]) && parts.length >= 3);
  valid(parts.every(p => /^[a-zA-Z0-9_.-]+$/.test(p) && p !== "." && p !== ".."));
}

async function inventory(source, selected) {
  const files = new Map();
  for (const bucket of selected) {
    const seen = new Set();
    let token;
    do {
      const page = await source("ListObjectsV2", { Bucket: bucket, ContinuationToken: token });
      valid(typeof page.IsTruncated === "boolean");
      for (const item of page.Contents ?? []) {
        if (item.Key.endsWith(".emptyFolderPlaceholder") && item.Size === 0) continue;
        checkPath(item.Key);
        valid(Number.isSafeInteger(item.Size) && item.Size > 0 && item.Size <= maxPhoto);
        valid(typeof item.ETag === "string" && item.ETag.length > 0);
        const id = bucket + "/" + item.Key;
        valid(!files.has(id));
        files.set(id, { bucket, key: item.Key, size: item.Size, etag: item.ETag,
          modified: item.LastModified.toISOString() });
      }
      token = page.NextContinuationToken;
      valid(!page.IsTruncated || (typeof token === "string" && token.length && !seen.has(token)));
      seen.add(token);
      if (!page.IsTruncated) break;
    } while (true);
  }
  return [...files.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([, file]) => file);
}

function pointer(project, file) {
  return "photos/v1/" + hash(JSON.stringify([project, file.bucket, file.key, file.size, file.etag, file.modified]));
}

async function verifyTarget(call, target) {
  const { Bucket, ExpectedBucketOwner, keyArn } = target;
  valid(/^[0-9]{12}$/.test(ExpectedBucketOwner) && !buckets.includes(Bucket));
  valid(/^arn:aws:kms:[a-z0-9-]+:[0-9]{12}:key\/[a-f0-9-]+$/.test(keyArn) && keyArn.split(":")[4] === ExpectedBucketOwner);
  const request = { Bucket, ExpectedBucketOwner };
  const v = await call("GetBucketVersioning", request);
  valid(v.Status === "Enabled");
  const block = (await call("GetPublicAccessBlock", request)).PublicAccessBlockConfiguration;
  valid(block?.BlockPublicAcls && block.IgnorePublicAcls && block.BlockPublicPolicy && block.RestrictPublicBuckets);
  return request;
}

async function readBytes(reply, size) {
  valid(reply.ContentLength === size);
  const bytes = Buffer.from(await reply.Body.transformToByteArray());
  valid(bytes.length === size);
  return bytes;
}

async function write(call, target, request, Key, Body) {
  const digest = checksum(Body);
  const saved = await call("PutObject", { ...request, Key, Body, IfNoneMatch: "*",
    ServerSideEncryption: "aws:kms", SSEKMSKeyId: target.keyArn, ChecksumSHA256: digest });
  valid(version(saved.VersionId) && saved.ChecksumSHA256 === digest);
  return { versionId: saved.VersionId, checksum: digest };
}

export async function backup({ source, vault, target, project, portraits, now = () => new Date() }) {
  valid(/^[a-z0-9]{20}$/.test(project) && typeof portraits === "boolean");
  const request = await verifyTarget(vault, target);
  const selected = portraits ? buckets : buckets.slice(0, 1);
  const started = now().toISOString();
  const files = await inventory(source, selected);
  valid(files.length > 0);
  const entries = [];
  let copied = 0;
  for (const file of files) {
    const Key = pointer(project, file);
    let old;
    try {
      old = await vault("HeadObject", { ...request, Key, ChecksumMode: "ENABLED" });
    } catch (error) {
      if (error.name !== "NotFound" || error.$metadata?.httpStatusCode !== 404) throw error;
    }
    let record;
    if (old) {
      valid(old.ContentLength === file.size && old.ServerSideEncryption === "aws:kms" && old.SSEKMSKeyId === target.keyArn);
      valid(version(old.VersionId) && /^[A-Za-z0-9+/]{43}=$/.test(old.ChecksumSHA256));
      record = { versionId: old.VersionId, checksum: old.ChecksumSHA256 };
    } else {
      const input = await source("GetObject", { Bucket: file.bucket, Key: file.key });
      valid(input.ETag === file.etag);
      const bytes = await readBytes(input, file.size);
      record = await write(vault, target, request, Key, bytes);
      copied++;
    }
    entries.push({ ...file, ...record });
  }
  valid(JSON.stringify(files) === JSON.stringify(await inventory(source, selected)));
  const finished = now().toISOString();
  const manifest = Buffer.from(JSON.stringify({ schema: 1, project, started, finished, selected, entries }));
  valid(manifest.length <= 32 * 1024 * 1024);
  const Key = "snapshots/v1/" + finished + "-" + randomUUID() + ".json";
  const receipt = await write(vault, target, request, Key, manifest);
  return { Key, ...receipt, count: entries.length, copied };
}

export async function recover({ vault, target, project, receipt, studio, stage }) {
  const request = await verifyTarget(vault, target);
  valid(uuid.test(studio) && version(receipt.versionId) && /^snapshots\/v1\/[0-9TZ:.-]+[a-f0-9-]+\.json$/.test(receipt.Key));
  const reply = await vault("GetObject", { ...request, Key: receipt.Key, VersionId: receipt.versionId });
  valid(reply.ContentLength > 0 && reply.ContentLength <= 32 * 1024 * 1024);
  const bytes = await readBytes(reply, reply.ContentLength);
  valid(checksum(bytes) === receipt.checksum);
  const manifest = JSON.parse(bytes.toString("utf8"));
  valid(manifest.schema === 1 && manifest.project === project && manifest.entries.length === receipt.count);
  const files = manifest.entries.filter(f => f.key.startsWith(studio + "/"));
  valid(files.length > 0);
  const seen = new Set();
  for (const file of files) {
    checkPath(file.key);
    valid(buckets.includes(file.bucket) && version(file.versionId) && file.size > 0 && file.size <= maxPhoto);
    const name = file.bucket + "/" + file.key;
    valid(!seen.has(name));
    seen.add(name);
    const response = await vault("GetObject", { ...request, Key: pointer(project, file), VersionId: file.versionId });
    const body = await readBytes(response, file.size);
    valid(checksum(body) === file.checksum);
    await stage(name, body);
  }
  return files.length;
}

async function readHealthInventory({ vault, request, target, project, portraits, Key, now }) {
  const reply = await vault("GetObject", { ...request, Key, ChecksumMode: "ENABLED" });
  valid(reply.ContentLength > 0 && reply.ContentLength <= maxPhoto && version(reply.VersionId));
  valid(reply.ServerSideEncryption === "aws:kms" && reply.SSEKMSKeyId === target.keyArn);
  const data = await readBytes(reply, reply.ContentLength);
  valid(checksum(data) === reply.ChecksumSHA256);
  const { schema, project: source, started, finished, selected, entries } = JSON.parse(data.toString("utf8"));
  valid(schema === 1 && source === project && Array.isArray(entries) && entries.length > 0);
  valid(JSON.stringify(selected) === JSON.stringify(portraits ? buckets : buckets.slice(0, 1)));
  const time = Date.parse(finished);
  const start = Date.parse(started);
  valid(start <= time && time <= now && new Date(time).toISOString() === finished);
  valid(Key.startsWith("snapshots/v1/" + finished + "-"));
  const names = new Set();
  for (const file of entries) {
    checkPath(file.key);
    valid(selected.includes(file.bucket) && version(file.versionId));
    valid(Number.isSafeInteger(file.size) && file.size > 0 && file.size <= maxPhoto);
    valid(/^[A-Za-z0-9+/]{43}=$/.test(file.checksum));
    const name = file.bucket + "/" + file.key;
    valid(!names.has(name));
    names.add(name);
  }
  return { names, time, start };
}

export async function checkSnapshots({ vault, target, project, portraits, now = Date.now() }) {
  valid(/^[a-z0-9]{20}$/.test(project) && typeof portraits === "boolean");
  const request = await verifyTarget(vault, target);
  const prefix = "snapshots/v1/";
  const windowStart = now - 3 * 3600000;
  const page = await vault("ListObjectsV2", { ...request, Prefix: prefix,
    StartAfter: prefix + new Date(windowStart).toISOString(), MaxKeys: 32 });
  valid(page.IsTruncated === false && Array.isArray(page.Contents) && page.Contents.length >= 2);
  const keys = page.Contents.map(item => item.Key).sort().reverse();
  valid(keys.every(key => /^snapshots\/v1\/[0-9TZ:.-]+-[0-9a-f-]+\.json$/.test(key)));
  const read = Key => readHealthInventory({ vault, request, target, project, portraits, Key, now });
  const latest = await read(keys[0]);
  const prior = await read(keys[1]);
  valid(prior.time >= windowStart && prior.time < latest.time && prior.time <= latest.start);
  let removed = 0;
  for (const name of prior.names) if (!latest.names.has(name)) removed++;
  const ageMinutes = Math.floor((now - latest.start) / 60000);
  return { count: latest.names.size, removed, ageMinutes, healthy: removed === 0 && ageMinutes < 90 };
}
