import { createRequire } from "node:module";
import { backup, checkSnapshots, recover } from "./worker.mjs";
import { mkdir, writeFile, rename } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const target = () => ({
  Bucket: process.env.VAULT_BUCKET,
  ExpectedBucketOwner: process.env.VAULT_ACCOUNT,
  keyArn: process.env.VAULT_KEY_ARN,
});

function client(config) {
  const sdk = require("@aws-sdk/client-s3");
  const s3 = new sdk.S3Client({ ...config, ignoreConfiguredEndpointUrls: true });
  return (name, args) => s3.send(new sdk[name + "Command"](args));
}

export async function handler() {
  try {
    const { SOURCE_PROJECT: project, SOURCE_REGION: region, SOURCE_SECRET, INCLUDE_PORTRAITS } = process.env;
    if (!/^[a-z0-9]{20}$/.test(project) || !/^[a-z0-9-]+$/.test(region) || !["yes", "no"].includes(INCLUDE_PORTRAITS)) throw new Error();
    const { SecretsManagerClient, GetSecretValueCommand } = require("@aws-sdk/client-secrets-manager");
    const secrets = new SecretsManagerClient({ ignoreConfiguredEndpointUrls: true });
    const secret = await secrets.send(new GetSecretValueCommand({ SecretId: SOURCE_SECRET }));
    const { accessKeyId, secretAccessKey } = JSON.parse(secret.SecretString);
    if (!accessKeyId || !secretAccessKey) throw new Error();
    const source = client({ region, endpoint: "https://" + project + ".storage.supabase.co/storage/v1/s3",
      forcePathStyle: true, credentials: { accessKeyId, secretAccessKey } });
    const result = await backup({ project, portraits: INCLUDE_PORTRAITS === "yes", source, vault: client({}), target: target() });
    console.log(JSON.stringify({ event: "verified-photo-snapshot", ...result }));
    return result;
  } catch {
    throw new Error("Photo backup failed. No recovery receipt issued.");
  }
}

export async function stageRecovery(args, directory) {
  const scratch = resolve(directory);
  await mkdir(scratch, { mode: 0o700 });
  const root = join(scratch, "incomplete");
  await mkdir(root, { mode: 0o700 });
  const count = await recover({ ...args, stage: async (name, body) => {
    const path = join(root, name);
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writeFile(path, body, { mode: 0o600, flag: "wx" });
  } });
  await rename(root, join(scratch, "verified"));
  return count;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { SOURCE_PROJECT: project, RECOVERY_RECEIPT, STUDIO_ID: studio } = process.env;
    if (process.argv.length !== 3 || !project) throw new Error();
    const count = await stageRecovery({ vault: client({}), target: target(), project,
      receipt: JSON.parse(RECOVERY_RECEIPT), studio }, process.argv[2]);
    console.log("Verified files:", count);
  } catch {
    console.error("Recovery failed. Quarantine any incomplete scratch directory.");
    process.exitCode = 1;
  }
}

export async function monitor() {
  try {
    const { SOURCE_PROJECT: project, INCLUDE_PORTRAITS } = process.env;
    if (!["yes", "no"].includes(INCLUDE_PORTRAITS)) throw new Error();
    const result = await checkSnapshots({ project, portraits: INCLUDE_PORTRAITS === "yes",
      vault: client({}), target: target() });
    console.log(JSON.stringify({ event: "photo-snapshot-health", ...result }));
    if (!result.healthy) throw new Error();
    return result;
  } catch {
    throw new Error("Photo snapshot health check failed. Review the recovery runbook.");
  }
}
