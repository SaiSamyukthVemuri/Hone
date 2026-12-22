#!/usr/bin/env node
// Constraint: read-only. It pulls, starts and deletes nothing, and never prints command output or logs.
import { spawnSync } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, readSync, readdirSync, statfsSync } from "node:fs";
import net from "node:net";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const DEFAULT_REGISTRY = "public.ecr.aws";
const REGISTRIES = new Set([DEFAULT_REGISTRY, "ghcr.io"]);
const PROJECT_LABEL = "com.supabase.cli.project";
const GIB = 1024 ** 3;

export const RUN_HEADROOM_BYTES = 512 * 1024 ** 2;
export const DEFAULT_KEEP_FREE_GIB = 30;

export const DB_LANE_EXCLUDE = "studio,imgproxy,realtime,edge-runtime,logflare,vector,storage-api";
const ALWAYS_PULLED = new Set(["postgres", "realtime", "storage-api"]);

const CONFIG_PORTS = [
  ["api", "port", "kong", "API"],
  ["db", "port", "postgres", "database"],
  ["db.pooler", "port", "supavisor", "connection pooler"],
  ["studio", "port", "studio", "Studio"],
  ["inbucket", "port", "mailpit", "test mail"],
  ["inbucket", "smtp_port", "mailpit", "test mail SMTP"],
  ["inbucket", "pop3_port", "mailpit", "test mail POP3"],
  ["analytics", "port", "logflare", "analytics"],
];

export const PHASES = {
  start: "starting the first stack",
  seed: "adding synthetic data",
  backup: "backing up",
  destroy: "deleting the first stack",
  rebuild: "starting the second stack",
  restore: "restoring",
  verify: "comparing the result",
  done: "finished",
};

export class UsageError extends Error {}

export function parseConfig(text) {
  const values = new Map();
  let section = "";
  for (const line of text.split("\n")) {
    const head = /^\s*\[([A-Za-z0-9_.]+)\]\s*(?:#.*)?$/.exec(line);
    if (head) section = head[1];
    const pair = /^\s*([a-z0-9_]+)\s*=\s*(?:"([^"]*)"|([A-Za-z0-9]+))\s*(?:#.*)?$/.exec(line);
    if (pair) values.set(section ? section + "." + pair[1] : pair[1], pair[2] ?? pair[3]);
  }
  return values;
}

export function neededImages(table, exclude, poolerOn, registry) {
  const base = registry + "/supabase";
  const known = new Set(Object.keys(table.images).map((k) => k.split(":")[0]));
  const out = new Set(exclude);
  for (const name of out) if (!known.has(name)) throw new UsageError("--exclude names a service that is not in the pinned image list");
  return Object.entries(table.images)
    .map(([image, digest]) => ({ service: image.split(":")[0], image, registry: base, ref: base + "/" + image, digest, pinnedHere: registry === "ghcr.io" || (table.verified_equal_on[image] ?? []).includes(base) }))
    .filter(({ service }) => ALWAYS_PULLED.has(service) || (!out.has(service) && (service !== "supavisor" || poolerOn)));
}

const list = (s) => s.split(",").map((x) => x.trim()).filter(Boolean);
const must = (m, what) => {
  if (!m) throw new UsageError("scripts/ops/restore-drill.sh no longer declares its " + what + " in the expected form");
  return m[1];
};

export function buildPlan({ target, workdir, exclude }, env = process.env, root = REPO_ROOT) {
  const registry = env.SUPABASE_INTERNAL_IMAGE_REGISTRY || DEFAULT_REGISTRY;
  if (!REGISTRIES.has(registry)) throw new UsageError("SUPABASE_INTERNAL_IMAGE_REGISTRY names a registry the pinned image list was not checked against");
  const table = JSON.parse(readFileSync(path.join(root, ".github/supabase-image-digests.json"), "utf8"));
  if (target === "restore-drill") {
    if (workdir || exclude) throw new UsageError("--workdir and --exclude do not apply to the restore drill");
    const drill = readFileSync(path.join(root, "scripts/ops/restore-drill.sh"), "utf8");
    const ports = must(/^for p in ((?:\d+ ?)+); do$/m.exec(drill), "ports").trim().split(" ");
    return {
      target,
      project: must(/^PROJECT_ID="([A-Za-z0-9_.-]+)"$/m.exec(drill), "project id"),
      cli: must(/^CLI="npx --yes supabase@([\d.]+)"/m.exec(drill), "CLI version"),
      tableCli: table.cli,
      images: neededImages(table, list(must(/^EXCLUDE="([a-z,-]+)"$/m.exec(drill), "excluded services")), false, registry),
      ports: ports.map((p) => ({ port: Number(p), use: "drill stack" })),
      versionOverrides: 0,
      mustBeFresh: true,
    };
  }
  if (target !== "local") throw new UsageError("--target must be restore-drill or local");
  const dir = path.resolve(workdir ?? root, "supabase");
  if (!existsSync(path.join(dir, "config.toml"))) throw new UsageError("--workdir must be a folder that holds supabase/config.toml");
  const config = parseConfig(readFileSync(path.join(dir, "config.toml"), "utf8"));
  const project = config.get("project_id") ?? "";
  if (!/^[A-Za-z0-9_.-]+$/.test(project)) throw new UsageError("supabase/config.toml has no usable project_id");
  const excluded = list(exclude ?? DB_LANE_EXCLUDE);
  const temp = path.join(dir, ".temp");
  return {
    target,
    project,
    cli: table.cli,
    tableCli: table.cli,
    images: neededImages(table, excluded, config.get("db.pooler.enabled") === "true", registry),
    ports: CONFIG_PORTS.filter(([section, key, service]) => config.has(section + "." + key) && config.get(section + ".enabled") !== "false" && !excluded.includes(service))
      .map(([section, key, , use]) => ({ port: Number(config.get(section + "." + key)), use })),
    versionOverrides: existsSync(temp) ? readdirSync(temp).filter((f) => f.endsWith("-version")).length : 0,
    mustBeFresh: false,
  };
}

// Security: every field must match a fixed shape, so log text or a secret in the file cannot reach the report.
export function parseRunRecord(text, project) {
  const f = Object.fromEntries(text.split("\n").filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
  const ok =
    f.project === project &&
    /^(RUNNING|PASS|FAIL)$/.test(f.result) &&
    Object.hasOwn(PHASES, f.phase) &&
    /^(pending|clean|left-behind|unknown)$/.test(f.cleanup) &&
    /^[1-9]\d{0,9}$/.test(f.pid) &&
    /^[0-9a-f]{40}$/.test(f.head) &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(f.at);
  return ok ? { result: f.result, phase: f.phase, cleanup: f.cleanup, pid: Number(f.pid), head: f.head, at: f.at } : "unreadable";
}

const DOCKER_READS = [["context", "show"], ["context", "inspect"], ["info"], ["image", "inspect"], ["ps"], ["volume", "ls"], ["network", "ls"]];

export function docker(args) {
  if (!DOCKER_READS.some((verb) => verb.every((word, i) => args[i] === word))) throw new Error("not a read-only docker command");
  const r = spawnSync("docker", args, { encoding: "utf8", timeout: 20_000, maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
  return { ok: r.status === 0, out: r.stdout ?? "", err: r.stderr ?? "" };
}

const lines = (s) => s.split("\n").map((l) => l.trim()).filter(Boolean);

function readImages(images) {
  const r = docker(["image", "inspect", "--format", "{{json .RepoTags}}\t{{json .RepoDigests}}", ...images.map((i) => i.ref)]);
  if (!r.ok && !(lines(r.err).length && lines(r.err).every((l) => /no such image/i.test(l)))) return null;
  const found = new Map();
  for (const line of lines(r.out)) {
    const [tags, digests] = line.split("\t").map((j) => JSON.parse(j) ?? []);
    for (const tag of tags) found.set(tag, digests.map((d) => d.split("@")[1]));
  }
  return Object.fromEntries(images.map(({ ref, digest, pinnedHere }) => {
    const digests = found.get(ref);
    if (!digests) return [ref, "missing"];
    return [ref, digests.includes(digest) ? "cached" : digests.length && pinnedHere ? "other-digest" : "unconfirmed"];
  }));
}

function readLeftovers(project) {
  const count = (args) => {
    const r = docker([...args, "--filter", "label=" + PROJECT_LABEL + "=" + project]);
    return r.ok ? lines(r.out) : null;
  };
  const containers = count(["ps", "-a", "--format", "{{.State}}"]);
  const volumes = count(["volume", "ls", "--format", "{{.Name}}"]);
  const networks = count(["network", "ls", "--format", "{{.Name}}"]);
  if (!containers || !volumes || !networks) return null;
  return { containers: containers.length, running: containers.filter((s) => s === "running").length, volumes: volumes.length, networks: networks.length };
}

function readPortOwners() {
  const r = docker(["ps", "--format", '{{.Label "' + PROJECT_LABEL + '"}}\t{{.Ports}}']);
  const owners = {};
  if (r.ok) {
    for (const line of r.out.split("\n")) {
      const [project, ports = ""] = line.split("\t");
      if (/^[A-Za-z0-9_.-]+$/.test(project)) for (const m of ports.matchAll(/:(\d+)->/g)) owners[m[1]] = project;
    }
  }
  return owners;
}

const connects = (port, host) =>
  new Promise((resolve) => {
    const socket = net.connect({ port, host });
    const end = (state) => {
      socket.destroy();
      resolve(state);
    };
    socket.setTimeout(2000, () => end("unknown"));
    socket.once("connect", () => end("used"));
    socket.once("error", (e) => end(e.code === "ECONNREFUSED" || (host === "::1" && /^(EADDRNOTAVAIL|EAFNOSUPPORT|ENETUNREACH)$/.test(e.code)) ? "free" : "unknown"));
  });

export async function probePort(port) {
  const states = await Promise.all([connects(port, "127.0.0.1"), connects(port, "::1")]);
  return states.includes("used") ? "used" : states.includes("unknown") ? "unknown" : "free";
}

function freeBytes(dir) {
  try {
    const s = statfsSync(dir);
    return s.bavail * s.bsize;
  } catch {
    return null;
  }
}

const recordPath = (project, env) => path.join(env.XDG_STATE_HOME || path.join(homedir(), ".local/state"), "hone/rehearsals", project + ".txt");

function readRecord(project, env) {
  const file = recordPath(project, env);
  if (!existsSync(file)) return null;
  try {
    const fd = openSync(file, "r");
    const buffer = Buffer.alloc(2048);
    const size = readSync(fd, buffer, 0, buffer.length, 0);
    closeSync(fd);
    return parseRunRecord(buffer.toString("utf8", 0, size), project);
  } catch {
    return "unreadable";
  }
}

function drillState(pid) {
  const r = spawnSync("ps", ["-ww", "-p", String(pid), "-o", "args="], { encoding: "utf8", timeout: 5_000, stdio: ["ignore", "pipe", "pipe"] });
  if (r.status === 0) return r.stdout.includes("restore-drill.sh") ? "running" : "gone";
  return r.status === 1 && !r.stdout.trim() && !r.stderr.trim() ? "gone" : "unknown";
}

export async function collectFacts(plan, env = process.env) {
  const context = docker(["context", "show"]);
  const endpoint = env.DOCKER_HOST || docker(["context", "inspect", "--format", "{{.Endpoints.docker.Host}}", context.out.trim() || "default"]).out.trim();
  const local = endpoint ? endpoint.startsWith("unix://") : null;
  const info = local ? docker(["info", "--format", "{{.DockerRootDir}}"]) : { ok: false, out: "" };
  const up = info.ok && info.out.trim().startsWith("/");
  const ports = {};
  for (const { port } of plan.ports) ports[port] = await probePort(port);
  const lastRun = readRecord(plan.project, env);
  return {
    dockerLocal: local,
    dockerUp: up,
    images: up ? readImages(plan.images) : null,
    freeDocker: up ? freeBytes(info.out.trim()) : null,
    freeTemp: freeBytes(tmpdir()),
    ports,
    portOwners: up ? readPortOwners() : {},
    leftovers: up ? readLeftovers(plan.project) : null,
    lastRun,
    lastRunState: lastRun?.result === "RUNNING" ? drillState(lastRun.pid) : null,
  };
}

const phaseWords = (last) => last.phase + " (" + PHASES[last.phase] + ")";
const gib = (bytes) => (Math.floor((bytes / GIB) * 10) / 10).toFixed(1) + " GiB";
const count = (n, one) => n + " " + one + (n === 1 ? "" : "s");

export function evaluate(plan, facts, { keepFreeGib = DEFAULT_KEEP_FREE_GIB } = {}) {
  const checks = [];
  const add = (name, status, detail) => checks.push({ name, status, detail });

  const last = facts.lastRun;
  const running = last?.result === "RUNNING" && facts.lastRunState === "running";
  const unsureRunning = last === "unreadable" || (last?.result === "RUNNING" && !running && facts.lastRunState !== "gone");
  if (running) add("running", "hold", "A drill is running now, at " + phaseWords(last) + ". Wait for it to finish.");
  else if (unsureRunning) add("running", "unknown", "A drill may still be running: " + (last === "unreadable" ? "its record could not be read." : "its process could not be checked."));

  if (facts.dockerLocal === false) add("docker", "hold", "Docker points at another machine. Use this machine's own Docker.");
  else if (!facts.dockerUp) add("docker", "unknown", "Docker did not answer, so images and leftovers were not checked.");
  else add("docker", "ok", "Docker on this machine answers.");

  const images = plan.images.map((i) => ({ ...i, cache: facts.images?.[i.ref] ?? "unknown" }));
  const having = (cache) => images.filter((i) => i.cache === cache).length;
  if (plan.cli !== plan.tableCli) add("images", "hold", "The drill uses CLI " + plan.cli + " but the pinned image list is for CLI " + plan.tableCli + ".");
  else if (having("other-digest")) add("images", "hold", count(having("other-digest"), "cached image") + " did not match the pinned digest.");
  else if (having("unknown")) add("images", "unknown", "The image cache could not be read.");
  else if (having("missing") || having("unconfirmed") || plan.versionOverrides) {
    const why = [];
    if (having("missing")) why.push(count(having("missing"), "image") + " not cached: the start will download from " + plan.images[0].registry + ", which can be refused when busy");
    if (having("unconfirmed")) why.push(count(having("unconfirmed"), "cached image") + " could not be confirmed as the pinned one");
    if (plan.versionOverrides) why.push("supabase/.temp holds version files that can replace the pinned versions");
    add("images", "attention", why.join("; ") + ".");
  } else add("images", "ok", "All " + images.length + " images are cached and match their digest.");

  const needBytes = keepFreeGib * GIB + RUN_HEADROOM_BYTES;
  const free = [facts.freeDocker, facts.freeTemp].filter((b) => b !== null);
  const lowest = free.length ? Math.min(...free) : null;
  const need = "needs " + (needBytes / GIB).toFixed(1) + " GiB (" + keepFreeGib + " GiB kept free, plus 0.5 GiB for the run)";
  if (lowest !== null && lowest < needBytes) add("disk", "hold", gib(lowest) + " free, " + need + ".");
  else if (facts.freeDocker === null) add("disk", "unknown", "Free space on Docker's disk could not be read; " + need + ".");
  else if (having("missing")) add("disk", "attention", gib(lowest) + " free, " + need + ". The images still to download are not counted; their size is not known.");
  else add("disk", "ok", gib(lowest) + " free, " + need + ".");

  const ports = plan.ports.map((p) => ({ ...p, state: facts.ports[p.port] ?? "unknown", heldBy: facts.portOwners[p.port] ?? null }));
  const used = ports.filter((p) => p.state === "used" || p.heldBy);
  const unsure = ports.filter((p) => p.state === "unknown" && !p.heldBy);
  if (used.length) add("ports", "hold", "In use: " + used.map((p) => p.port + " (" + p.use + (p.heldBy ? ", held by stack " + p.heldBy : "") + ")").join(", ") + ".");
  else if (unsure.length) add("ports", "unknown", "No clear answer from: " + unsure.map((p) => p.port).join(", ") + ".");
  else add("ports", "ok", "All " + ports.length + " ports are free.");

  const left = facts.leftovers;
  if (running) add("cleanup", "attention", "The drill that is running cleans up when it ends.");
  else if (!left) add("cleanup", "unknown", "Leftovers from the last run could not be checked.");
  else if (left.containers || left.volumes || left.networks) {
    const what = "Still there from an earlier run of " + plan.project + ": " + count(left.containers, "container") + " (" + left.running + " running), " + count(left.volumes, "volume") + ", " + count(left.networks, "network") + ".";
    add("cleanup", left.containers || plan.mustBeFresh ? "hold" : "attention", what + " Check who owns it before clearing anything.");
  } else if (last?.result === "RUNNING" && !unsureRunning) add("cleanup", "attention", "The last run stopped without finishing. Nothing was left behind in Docker.");
  else add("cleanup", "ok", "Nothing is left from an earlier run of " + plan.project + ".");

  const blocked = checks.find((c) => c.status === "hold") ?? checks.find((c) => c.status === "unknown");
  return {
    target: plan.target,
    project: plan.project,
    cli: plan.cli,
    phase: "before start",
    result: !blocked ? "READY" : blocked.status === "hold" ? "HOLD" : "NOT CHECKED",
    stoppedAt: blocked?.name ?? null,
    checks,
    images: images.map(({ registry, image, digest, cache }) => ({ registry, image, digest, cache })),
    disk: { freeDockerBytes: facts.freeDocker, freeTempBytes: facts.freeTemp, neededBytes: needBytes },
    ports,
    leftovers: left,
    lastRun: last,
    lastRunState: facts.lastRunState ?? null,
  };
}

const CACHE_WORDS = { cached: "cached", missing: "not cached", "other-digest": "WRONG DIGEST", unconfirmed: "unconfirmed", unknown: "not checked" };

function lastRunLine(last, state) {
  if (!last) return "no record";
  if (last === "unreadable") return "the record could not be read";
  const seen = { running: "running now, at ", gone: "did not finish; last seen at " }[state] ?? "may still be running; last seen at ";
  const what = { PASS: "passed", FAIL: "failed at " + phaseWords(last), RUNNING: seen + phaseWords(last) }[last.result];
  const cleanup = { pending: "cleanup not recorded", clean: "cleanup complete", "left-behind": "cleanup left something behind", unknown: "cleanup could not be confirmed" }[last.cleanup];
  return what + "; " + cleanup + "; " + last.at + "; commit " + last.head.slice(0, 9);
}

export function render(r) {
  return [
    "Rehearsal preflight: " + r.target + " (stack " + r.project + ", Supabase CLI " + r.cli + ")",
    "Phase: " + r.phase,
    "Result: " + r.result + (r.stoppedAt ? " at " + r.stoppedAt : ""),
    "",
    ...r.checks.map((c) => c.status.toUpperCase().padEnd(10) + c.name.padEnd(9) + c.detail),
    "",
    "Images needed:",
    ...r.images.map((i) => "  " + CACHE_WORDS[i.cache].padEnd(13) + i.registry + "/" + i.image + " " + i.digest),
    "",
    "Last run that started: " + lastRunLine(r.lastRun, r.lastRunState),
  ].join("\n");
}

export function parseArgs(argv) {
  const o = { json: false };
  const names = { "--target": "target", "--workdir": "workdir", "--exclude": "exclude", "--keep-free-gib": "keepFreeGib" };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--json") o.json = true;
    else if (Object.hasOwn(names, argv[i]) && argv[i + 1] !== undefined) o[names[argv[i]]] = argv[++i];
    else throw new UsageError("unknown option or missing value");
  }
  if (o.keepFreeGib !== undefined && !/^\d{1,5}$/.test(o.keepFreeGib)) throw new UsageError("--keep-free-gib must be a whole number");
  return { ...o, keepFreeGib: o.keepFreeGib === undefined ? DEFAULT_KEEP_FREE_GIB : Number(o.keepFreeGib) };
}

const USAGE = "usage: rehearsal-preflight.mjs --target restore-drill|local [--workdir DIR] [--exclude a,b] [--keep-free-gib N] [--json]";

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = parseArgs(process.argv.slice(2));
    const plan = buildPlan(options, process.env);
    const report = evaluate(plan, await collectFacts(plan), options);
    console.log(options.json ? JSON.stringify(report, null, 2) : render(report));
    process.exitCode = { READY: 0, HOLD: 1, "NOT CHECKED": 2 }[report.result];
  } catch (e) {
    console.error(e instanceof UsageError ? e.message + "\n" + USAGE : "The preflight itself failed: " + (e instanceof Error ? e.name : "unknown error"));
    process.exitCode = 2;
  }
}
