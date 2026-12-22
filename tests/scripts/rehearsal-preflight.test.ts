import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
// @ts-expect-error - .mjs utility ships without type declarations
import { DB_LANE_EXCLUDE, PHASES, buildPlan, docker, evaluate, parseArgs, parseRunRecord, probePort, render } from "../../scripts/ops/rehearsal-preflight.mjs";
import { makeTmpDir } from "@/tests/helpers/tmp-dir";

const ROOT = process.cwd();
const SHA = "a".repeat(40);
const GIB = 1024 ** 3;
const table = JSON.parse(readFileSync(".github/supabase-image-digests.json", "utf8")) as { cli: string; images: Record<string, string> };
const drill = buildPlan({ target: "restore-drill" }, {});
const local = buildPlan({ target: "local" }, {});

type Image = { ref: string; image: string; digest: string };
type Port = { port: number };
type Plan = { images: Image[]; ports: Port[]; mustBeFresh: boolean; project: string };

const goodFacts = (plan: Plan, over: Record<string, unknown> = {}) => ({
  dockerLocal: true,
  dockerUp: true,
  images: Object.fromEntries(plan.images.map((i) => [i.ref, "cached"])),
  freeDocker: 60 * GIB,
  freeTemp: 60 * GIB,
  ports: Object.fromEntries(plan.ports.map((p) => [p.port, "free"])),
  portOwners: {},
  leftovers: { containers: 0, running: 0, volumes: 0, networks: 0 },
  lastRun: null,
  ...over,
});
const check = (report: { checks: { name: string; status: string; detail: string }[] }, name: string) => report.checks.find((c) => c.name === name)!;
const imagesWith = (plan: Plan, first: string) => Object.fromEntries(plan.images.map((i, n) => [i.ref, n === 0 ? first : "cached"]));

describe("what a rehearsal needs is read from the scripts that run it", () => {
  it("restore drill: its own project, pinned CLI, ports and images", () => {
    expect(drill.project).toBe("hone-restore-drill");
    expect(drill.cli).toBe(table.cli);
    expect(drill.ports.map((p: Port) => p.port)).toEqual([56520, 56521, 56522, 56523, 56524, 56527, 56529, 8683]);
    expect(drill.images.map((i: Image) => i.image.split(":")[0]).sort()).toEqual(["gotrue", "kong", "postgres", "postgrest", "realtime", "storage-api"]);
  });

  it("local: the CI database lane's exclusions, and only the ports of services that start", () => {
    const ci = readFileSync(".github/workflows/ci.yml", "utf8");
    const job = ci.slice(ci.indexOf("- name: Start local Supabase (DB + REST API)"));
    expect(/run: supabase start -x (\S+) /.exec(job)?.[1]).toBe(DB_LANE_EXCLUDE);
    expect(local.ports.map((p: Port) => p.port)).toEqual([54321, 54322, 54324]);
    const names = local.images.map((i: Image) => i.image.split(":")[0]);
    expect(names).toEqual(expect.arrayContaining(["postgres", "realtime", "storage-api", "kong", "mailpit"]));
    expect(names).not.toContain("studio");
    expect(names).not.toContain("supavisor");
  });

  it("every image carries the committed digest and the registry this start will use", () => {
    const inCi = buildPlan({ target: "restore-drill" }, { SUPABASE_INTERNAL_IMAGE_REGISTRY: "ghcr.io" });
    for (const [plan, registry] of [[drill, "public.ecr.aws"], [local, "public.ecr.aws"], [inCi, "ghcr.io"]] as const)
      for (const i of plan.images as (Image & { pinnedHere: boolean })[]) {
        expect(i.ref).toBe(registry + "/supabase/" + i.image);
        expect(i.digest).toBe(table.images[i.image]);
        expect(i.pinnedHere).toBe(true);
      }
    const vector = buildPlan({ target: "local", exclude: "studio" }, {}).images.find((i: Image) => i.image.startsWith("vector:"));
    expect(vector.pinnedHere).toBe(false);
    expect(() => buildPlan({ target: "local" }, { SUPABASE_INTERNAL_IMAGE_REGISTRY: "user:secret@example.test" })).toThrow(/^(?!.*secret).*not checked against$/);
  });

  it("refuses options it cannot honour", () => {
    expect(() => buildPlan({ target: "production" })).toThrow(/--target/);
    expect(() => buildPlan({ target: "local", workdir: "/nonexistent" })).toThrow(/--workdir/);
    expect(() => buildPlan({ target: "local", exclude: "nonsense" })).toThrow(/--exclude/);
    expect(() => buildPlan({ target: "restore-drill", exclude: "studio" })).toThrow(/do not apply/);
    expect(() => parseArgs(["--keep-free-gib", "-5"])).toThrow(/whole number/);
    expect(() => parseArgs(["--pull"])).toThrow(/unknown option/);
  });
});

describe("the verdict", () => {
  it("is READY only when every check is good", () => {
    const r = evaluate(drill, goodFacts(drill));
    expect(r).toMatchObject({ phase: "before start", result: "READY", stoppedAt: null });
    expect(r.checks.every((c: { status: string }) => c.status === "ok")).toBe(true);
  });

  it("holds just above the disk floor, the state that stopped a real run halfway", () => {
    const r = evaluate(drill, goodFacts(drill, { freeDocker: 30 * GIB + 170 * 1024 ** 2 }));
    expect(r).toMatchObject({ result: "HOLD", stoppedAt: "disk" });
    expect(check(r, "disk").detail).toBe("30.1 GiB free, needs 30.5 GiB (30 GiB kept free, plus 0.5 GiB for the run).");
    expect(evaluate(drill, goodFacts(drill, { freeDocker: 30.5 * GIB })).result).toBe("READY");
    expect(evaluate(drill, goodFacts(drill, { freeTemp: 5 * GIB })).stoppedAt).toBe("disk");
    expect(evaluate(drill, goodFacts(drill, { freeDocker: 10 * GIB, freeTemp: 10 * GIB }), { keepFreeGib: 5 }).result).toBe("READY");
  });

  it("holds when a cached image is not the pinned one", () => {
    const r = evaluate(drill, goodFacts(drill, { images: imagesWith(drill, "other-digest") }));
    expect(r).toMatchObject({ result: "HOLD", stoppedAt: "images" });
    expect(render(r)).toContain("WRONG DIGEST");
  });

  it("a missing image is named and its unknown size is said, never counted as zero", () => {
    const r = evaluate(drill, goodFacts(drill, { images: imagesWith(drill, "missing") }));
    expect(r.result).toBe("READY");
    expect(check(r, "images")).toMatchObject({ status: "attention", detail: expect.stringContaining("1 image not cached") });
    expect(check(r, "disk")).toMatchObject({ status: "attention", detail: expect.stringContaining("size is not known") });
    expect(render(r)).toContain("not cached   public.ecr.aws/supabase/" + drill.images[0].image + " " + drill.images[0].digest);
  });

  it("names the busy port and the stack that holds it", () => {
    const r = evaluate(local, goodFacts(local, { ports: { ...goodFacts(local).ports, 54322: "used" }, portOwners: { 54322: "other-stack" } }));
    expect(r).toMatchObject({ result: "HOLD", stoppedAt: "ports" });
    expect(check(r, "ports").detail).toBe("In use: 54322 (database, held by stack other-stack).");
  });

  it("leftovers hold the drill; kept volumes of a local stack are only pointed out", () => {
    const volumes = { leftovers: { containers: 0, running: 0, volumes: 2, networks: 1 } };
    expect(evaluate(drill, goodFacts(drill, volumes))).toMatchObject({ result: "HOLD", stoppedAt: "cleanup" });
    expect(evaluate(local, goodFacts(local, volumes)).result).toBe("READY");
    expect(check(evaluate(local, goodFacts(local, volumes)), "cleanup").status).toBe("attention");
    expect(evaluate(local, goodFacts(local, { leftovers: { containers: 3, running: 0, volumes: 2, networks: 1 } })).stoppedAt).toBe("cleanup");
  });

  it("what could not be read is NOT CHECKED, never ready", () => {
    const down = { dockerLocal: true, dockerUp: false, images: null, freeDocker: null, leftovers: null };
    const r = evaluate(drill, goodFacts(drill, down));
    expect(r.result).toBe("NOT CHECKED");
    for (const name of ["docker", "images", "disk", "cleanup"]) expect(check(r, name).status).toBe("unknown");
    expect(evaluate(drill, goodFacts(drill, { ports: {} })).result).toBe("NOT CHECKED");
    expect(evaluate(drill, goodFacts(drill, { ...down, dockerLocal: false }))).toMatchObject({ result: "HOLD", stoppedAt: "docker" });
  });

  it("holds when the images are pinned for another CLI", () => {
    expect(evaluate({ ...drill, cli: "9.9.9" }, goodFacts(drill)).stoppedAt).toBe("images");
    expect(check(evaluate({ ...local, versionOverrides: 1 }, goodFacts(local)), "images").status).toBe("attention");
  });
});

describe("the last run's record", () => {
  const record = (over: Record<string, string> = {}) =>
    Object.entries({ project: "p", result: "FAIL", phase: "rebuild", cleanup: "left-behind", pid: "4242", head: SHA, at: "2026-12-22T10:00:00Z", ...over })
      .map(([k, v]) => k + "=" + v)
      .join("\n") + "\n";

  it("gives the exact failed phase and the cleanup result", () => {
    const text = render(evaluate(drill, goodFacts(drill, { lastRun: parseRunRecord(record(), "p") })));
    expect(text).toContain("Last run that started: failed at rebuild (starting the second stack); cleanup left something behind; 2026-12-22T10:00:00Z; commit aaaaaaaaa");
  });

  it("refuses any value outside the fixed set, so log text or a secret cannot be shown", () => {
    for (const over of [{ phase: "password=hunter2" }, { result: "ERROR" }, { cleanup: "x" }, { head: "zz" }, { at: "today" }, { pid: "0" }, { pid: "1; rm" }, { project: "q" }, { phase: "constructor" }] as Record<string, string>[])
      expect(parseRunRecord(record(over), "p")).toBe("unreadable");
    expect(parseRunRecord("", "p")).toBe("unreadable");
  });

  it("a drill that is still running holds the next one, with or without containers", () => {
    const lastRun = parseRunRecord(record({ result: "RUNNING", cleanup: "pending" }), "p");
    const busy = { containers: 4, running: 4, volumes: 2, networks: 1 };
    for (const leftovers of [goodFacts(drill).leftovers, busy, null]) {
      const r = evaluate(drill, goodFacts(drill, { lastRun, lastRunState: "running", leftovers }));
      expect(r).toMatchObject({ result: "HOLD", stoppedAt: "running" });
      expect(check(r, "running").detail).toContain("A drill is running now, at rebuild (starting the second stack).");
      expect(render(r)).not.toMatch(/stopped without finishing|did not finish|earlier run/);
    }
  });

  it("a run whose process cannot be checked is NOT CHECKED, and one that is gone is only pointed out", () => {
    const lastRun = parseRunRecord(record({ result: "RUNNING", cleanup: "pending" }), "p");
    const unsure = evaluate(drill, goodFacts(drill, { lastRun, lastRunState: "unknown" }));
    expect(unsure).toMatchObject({ result: "NOT CHECKED", stoppedAt: "running" });
    expect(render(unsure)).toContain("may still be running");
    expect(render(unsure)).not.toMatch(/stopped without finishing|did not finish/);
    expect(evaluate(drill, goodFacts(drill, { lastRun: "unreadable" }))).toMatchObject({ result: "NOT CHECKED", stoppedAt: "running" });
    const gone = evaluate(drill, goodFacts(drill, { lastRun, lastRunState: "gone" }));
    expect(gone.result).toBe("READY");
    expect(check(gone, "cleanup")).toMatchObject({ status: "attention", detail: expect.stringContaining("stopped without finishing") });
  });
});

it("a listening port is used and a closed one is free", async () => {
  const server = net.createServer().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const { port } = server.address() as net.AddressInfo;
  expect(await probePort(port)).toBe("used");
  await new Promise((r) => server.close(r));
  expect(await probePort(port)).toBe("free");
});

it("only reads may reach docker", () => {
  for (const args of [["pull", "x"], ["run", "x"], ["start", "x"], ["image", "rm", "x"], ["volume", "rm", "x"], ["network", "prune"], ["system", "prune"], ["login"], ["logs", "x"], []])
    expect(() => docker(args)).toThrow(/not a read-only/);
});

function sandbox(files: Record<string, string>) {
  const dir = makeTmpDir("rehearsal-preflight-");
  mkdirSync(path.join(dir, "bin"));
  mkdirSync(path.join(dir, "tmp"));
  for (const [name, body] of Object.entries(files)) {
    writeFileSync(path.join(dir, "bin", name), "#!/usr/bin/env bash\n" + body);
    chmodSync(path.join(dir, "bin", name), 0o755);
  }
  const env = {
    PATH: [path.join(dir, "bin"), path.dirname(process.execPath), process.env.PATH].join(":"),
    NODE_ENV: "test" as const,
    HOME: dir,
    TMPDIR: path.join(dir, "tmp"),
    XDG_STATE_HOME: path.join(dir, "state"),
    CALLS: path.join(dir, "calls"),
  };
  return { dir, env, record: path.join(dir, "state/hone/rehearsals/hone-restore-drill.txt") };
}

const emptyDocker = ['case "$1 $2" in', '  "context show") echo default ;;', '  "context inspect") echo unix:///var/run/docker.sock ;;', '  "info --format") echo / ;;', '  "image inspect") echo "No such image: x" >&2; exit 1 ;;', "esac"].join("\n");

describe("the command itself, with a stand-in for docker", () => {
  const first = local.images[0] as Image;
  const inspect = (local.images as Image[]).slice(1).map((i) => JSON.stringify([i.ref]) + "\t" + JSON.stringify(["public.ecr.aws/supabase/x@" + i.digest]));
  const FAKE = [
    'printf "%s\\n" "$*" >>"$CALLS"',
    'case "$1 $2" in',
    '  "context show") echo default ;;',
    '  "context inspect") echo unix:///var/run/docker.sock ;;',
    '  "info --format") echo / ;;',
    '  "image inspect") cat "$HOME/inspect"; echo "Error response from daemon: No such image: ' + first.ref + '" >&2; exit 1 ;;',
    '  "ps -a"|"ps --format"|"volume ls"|"network ls") ;;',
    '  *) echo "SECRET-FROM-DOCKER $*" >&2; exit 9 ;;',
    "esac",
  ].join("\n");

  function workdir(dir: string, port: number) {
    mkdirSync(path.join(dir, "supabase"), { recursive: true });
    writeFileSync(path.join(dir, "supabase/config.toml"), 'project_id = "own-stack"\n[api]\nport = ' + port + "\n[auth]\nsecret = \"env(TOP_SECRET)\"\n");
  }
  const run = (box: ReturnType<typeof sandbox>, extra: string[] = [], env: Record<string, string> = {}) =>
    spawnSync(process.execPath, ["scripts/ops/rehearsal-preflight.mjs", "--target", "local", "--workdir", box.dir, "--keep-free-gib", "0", ...extra], {
      cwd: ROOT,
      encoding: "utf8",
      env: { ...box.env, SUPABASE_ACCESS_TOKEN: "sbp_should_never_appear", ...env },
    });
  let server: net.Server | null = null;
  afterEach(() => {
    server?.close();
    server = null;
  });

  async function closedPort() {
    const s = net.createServer().listen(0, "127.0.0.1");
    await new Promise((r) => s.once("listening", r));
    const { port } = s.address() as net.AddressInfo;
    await new Promise((r) => s.close(r));
    return port;
  }

  it("reports, exits 0, reads only, writes nothing and leaks nothing", async () => {
    const box = sandbox({ docker: FAKE });
    writeFileSync(path.join(box.dir, "inspect"), inspect.join("\n") + "\n");
    workdir(box.dir, await closedPort());
    const r = run(box);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("Result: READY");
    expect(r.stdout).toContain("not cached   " + first.ref + " " + first.digest);
    expect(r.stdout).toContain("cached       " + local.images[1].ref + " " + local.images[1].digest);
    expect(r.stdout).toContain("Last run that started: no record");
    expect(r.stdout).not.toMatch(/sbp_|TOP_SECRET|SECRET-FROM-DOCKER/);
    const verbs = readFileSync(box.env.CALLS, "utf8").trim().split("\n").map((l) => l.split(" ").slice(0, 2).join(" "));
    expect([...new Set(verbs)].sort()).toEqual(["context inspect", "context show", "image inspect", "info --format", "network ls", "ps --format", "ps -a", "volume ls"]);
    expect(readFileSync(box.env.CALLS, "utf8").match(/label=com\.supabase\.cli\.project=own-stack/g)).toHaveLength(3);
    expect(existsSync(box.env.XDG_STATE_HOME)).toBe(false);
  });

  it("exits 1 for a busy port, and --json carries the same result", async () => {
    const box = sandbox({ docker: FAKE });
    writeFileSync(path.join(box.dir, "inspect"), inspect.join("\n") + "\n");
    server = net.createServer().listen(0, "127.0.0.1");
    await new Promise((r) => server!.once("listening", r));
    workdir(box.dir, (server.address() as net.AddressInfo).port);
    const r = run(box, ["--json"]);
    expect(r.status).toBe(1);
    expect(JSON.parse(r.stdout)).toMatchObject({ phase: "before start", result: "HOLD", stoppedAt: "ports" });
  });

  it("exits 1 when a cached image has another digest, and says when a digest is not recorded", async () => {
    const box = sandbox({ docker: FAKE });
    workdir(box.dir, await closedPort());
    const wrong = JSON.stringify([first.ref]) + "\t" + JSON.stringify(["ghcr.io/supabase/x@sha256:" + "0".repeat(64)]);
    writeFileSync(path.join(box.dir, "inspect"), [wrong, ...inspect].join("\n") + "\n");
    const r = run(box);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("Result: HOLD at images");
    expect(r.stdout).toContain("WRONG DIGEST " + first.ref);
    writeFileSync(path.join(box.dir, "inspect"), [JSON.stringify([first.ref]) + "\tnull", ...inspect].join("\n") + "\n");
    expect(run(box).stdout).toContain("unconfirmed  " + first.ref);
  });

  it("exits 2 when docker fails, without repeating what docker said", async () => {
    const box = sandbox({ docker: 'echo "SECRET-FROM-DOCKER" >&2; exit 1' });
    workdir(box.dir, await closedPort());
    const r = run(box);
    expect(r.status).toBe(2);
    expect(r.stdout).toContain("Result: NOT CHECKED at docker");
    expect(r.stdout + r.stderr).not.toContain("SECRET-FROM-DOCKER");
  });

  it("never asks a docker on another machine", async () => {
    const box = sandbox({ docker: FAKE });
    workdir(box.dir, await closedPort());
    const r = run(box, [], { DOCKER_HOST: "tcp://192.0.2.1:2375" });
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("Result: HOLD at docker");
    expect(readFileSync(box.env.CALLS, "utf8").trim()).toBe("context show");
  });
});

describe("the restore drill records its phase and cleanup, with stand-ins for every tool", () => {
  const drillRun = (files: Record<string, string>) => {
    const box = sandbox({ curl: "exit 1", ...files });
    const r = spawnSync("bash", ["scripts/ops/restore-drill.sh", path.join(box.dir, "evidence")], { cwd: ROOT, encoding: "utf8", env: box.env });
    return { r, record: parseRunRecord(readFileSync(box.record, "utf8"), "hone-restore-drill") };
  };

  it("a stack that will not start: failed at start, nothing left behind, same exit code", () => {
    const { r, record } = drillRun({ docker: "exit 0", npx: 'case "$*" in *" start "*) echo "raw start log"; exit 7;; esac' });
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("FAIL: stack start (before)");
    expect(record).toMatchObject({ result: "FAIL", phase: "start", cleanup: "clean" });
  });

  it("a failed seed with a container left: failed at seed, left behind", () => {
    const { r, record } = drillRun({ npx: "exit 0", docker: 'case "$1" in exec) exit 5;; ps) echo abc123;; esac' });
    expect(r.status).not.toBe(0);
    expect(record).toMatchObject({ result: "FAIL", phase: "seed", cleanup: "left-behind" });
  });

  it("docker gone at cleanup is unknown, not clean", () => {
    expect(drillRun({ npx: "exit 1", docker: "exit 1" }).record).toMatchObject({ phase: "start", cleanup: "unknown" });
  });

  it("a record that cannot be written never changes the drill's own result", () => {
    const box = sandbox({ curl: "exit 1", docker: "exit 0", npx: "exit 1" });
    writeFileSync(box.env.XDG_STATE_HOME, "a file, not a folder");
    const r = spawnSync("bash", ["scripts/ops/restore-drill.sh", path.join(box.dir, "evidence")], { cwd: ROOT, encoding: "utf8", env: box.env });
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("FAIL: stack start (before)");
  });

  const STUCK_START = 'case "$*" in *" start "*) touch "$HOME/started"; exec sleep 60;; *" stop "*) echo "$*" >"$HOME/stopped";; esac';
  const startDrill = async (box: ReturnType<typeof sandbox>) => {
    const child = spawn("bash", ["scripts/ops/restore-drill.sh", path.join(box.dir, "evidence")], { cwd: ROOT, env: box.env, detached: true, stdio: ["ignore", "pipe", "ignore"] });
    const ended = new Promise<NodeJS.Signals | null>((r) => child.once("exit", (_code, signal) => r(signal)));
    onTestFinished(() => {
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {}
    });
    await vi.waitFor(() => expect(existsSync(path.join(box.dir, "started"))).toBe(true), { timeout: 10_000 });
    return (signal: NodeJS.Signals) => {
      child.stdout.destroy();
      process.kill(-child.pid!, signal);
      return ended;
    };
  };
  const preflight = (box: ReturnType<typeof sandbox>) =>
    spawnSync(process.execPath, ["scripts/ops/rehearsal-preflight.mjs", "--target", "restore-drill", "--keep-free-gib", "0"], { cwd: ROOT, encoding: "utf8", env: box.env });

  it.each(["SIGINT", "SIGTERM", "SIGHUP"] as const)("a drill ended by %s is a failure at the phase it was in, never a pass", async (signal) => {
    const box = sandbox({ curl: "exit 1", docker: emptyDocker, npx: STUCK_START });
    const stop = await startDrill(box);
    expect(await stop(signal)).toBe(signal);
    expect(readFileSync(path.join(box.dir, "stopped"), "utf8")).toContain("--no-backup");
    expect(parseRunRecord(readFileSync(box.record, "utf8"), "hone-restore-drill")).toMatchObject({ result: "FAIL", phase: "start", cleanup: "clean" });
    expect(preflight(box).stdout).toContain("Last run that started: failed at start");
  });

  it("a drill that is still downloading images holds the next one; once killed it is reported as stopped", async () => {
    const box = sandbox({ curl: "exit 1", docker: emptyDocker, npx: STUCK_START });
    const stop = await startDrill(box);
    const during = preflight(box);
    expect(during.stdout).toContain("Result: HOLD at running");
    expect(during.stdout).toContain("A drill is running now, at start");
    expect(during.status).toBe(1);

    const ps = path.join(box.dir, "bin/ps");
    writeFileSync(ps, '#!/usr/bin/env bash\necho "SECRET-FROM-PS" >&2; exit 1\n');
    chmodSync(ps, 0o755);
    const unsure = preflight(box);
    expect(unsure.stdout).toContain("Result: NOT CHECKED at running");
    expect(unsure.stdout + unsure.stderr).not.toContain("SECRET-FROM-PS");
    rmSync(ps);

    expect(await stop("SIGKILL")).toBe("SIGKILL");
    const after = preflight(box);
    expect(after.stdout).toContain("The last run stopped without finishing.");
    expect(after.stdout).not.toContain("running now");
  });

  it("a process number that now belongs to another program is not a running drill", () => {
    const box = sandbox({ docker: emptyDocker });
    mkdirSync(path.dirname(box.record), { recursive: true });
    writeFileSync(box.record, ["project=hone-restore-drill", "result=RUNNING", "phase=seed", "cleanup=pending", "pid=" + process.pid, "head=" + SHA, "at=2026-12-22T10:00:00Z", ""].join("\n"));
    expect(preflight(box).stdout).toContain("The last run stopped without finishing.");
  });

  const STORE_CURL = [
    'url=""; out=""; data=""',
    'while [ $# -gt 0 ]; do case "$1" in http*) url="$1";; -o) out="$2"; shift;; --data-binary) data="${2#@}"; shift;; esac; shift; done',
    'kept="$HOME/$(basename "$url")"',
    'if [ -n "$data" ]; then cp "$data" "$kept"; else cp "$kept" "$out"; fi',
  ].join("\n");
  const WORKING_DOCKER = [
    '[ "$1" = exec ] || exit 0',
    'case "$*" in',
    '  *pg_dump*) printf "COPY public.clients (id)\nCOPY auth.identities (id)\n" ;;',
    '  *bucket_id*) printf "b|1|1|p\nb|2|1|p\nb|3|1|p\n" ;;',
    '  *) cat >/dev/null; printf "public.clients rows=1 md5=a\nstorage.objects rows=3 md5=b\n" ;;',
    "esac",
  ].join("\n");

  it("only a drill that compared everything and matched is recorded as passed", () => {
    const { r, record } = drillRun({ npx: "exit 0", docker: WORKING_DOCKER, curl: STORE_CURL });
    expect(r.stdout).toContain("result=PASS");
    expect(r.status).toBe(0);
    expect(record).toMatchObject({ result: "PASS", phase: "done", cleanup: "clean" });
  });

  it("a drill whose restored bytes differ is recorded as failed at verify", () => {
    const { r, record } = drillRun({ npx: "exit 0", docker: WORKING_DOCKER, curl: STORE_CURL + '\n[ -z "$out" ] || echo changed >>"$out"' });
    expect(r.stdout).toContain("result=FAIL");
    expect(r.status).toBe(1);
    expect(record).toMatchObject({ result: "FAIL", phase: "verify", cleanup: "clean" });
  });

  it("every phase the drill names is one the preflight can explain", () => {
    const script = readFileSync("scripts/ops/restore-drill.sh", "utf8");
    const named = [...script.matchAll(/^phase ([a-z]+)$/gm)].map((m) => m[1]);
    expect([...named, "done"]).toEqual(Object.keys(PHASES));
  });
});
