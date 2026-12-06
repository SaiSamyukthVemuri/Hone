import { afterEach, describe, expect, it, vi } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

vi.setConfig({ testTimeout: 120_000 });

const SCRIPT = path.resolve(__dirname, "../../scripts/ci/playwright-system-deps.sh");
const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) {
    spawnSync("fuser", ["-k", "-KILL", path.join(dir, "lock-frontend")], { stdio: "ignore" });
    spawnSync("pkill", ["-KILL", "-f", dir]);
    rmSync(dir, { recursive: true, force: true });
  }
});

type Mode = "ok" | "stall-then-ok" | "stall" | "stall-leak" | "fail";

function setup(mode: Mode, cached: string[] = [], mirrorUrl = "http://azure.archive.ubuntu.com/ubuntu/") {
  const dir = mkdtempSync(path.join(tmpdir(), "hone-pw-deps-"));
  scratch.push(dir);
  const bin = path.join(dir, "bin");
  const archives = path.join(dir, "archives");
  const cache = path.join(dir, "apt-debs");
  const mirrors = path.join(dir, "apt-mirrors.txt");
  const lock = path.join(dir, "lock-frontend");
  const trace = path.join(dir, "trace");
  const conf = path.join(dir, "apt.conf.d");
  for (const d of [bin, archives, conf]) mkdirSync(d);
  if (cached.length) {
    mkdirSync(cache);
    for (const f of cached) writeFileSync(path.join(cache, f), "deb");
  }
  writeFileSync(mirrors, `${mirrorUrl}\tpriority:1\n`);
  writeFileSync(lock, "");
  const exe = (name: string, body: string) => {
    writeFileSync(path.join(bin, name), `#!/bin/bash\n${body}\n`);
    chmodSync(path.join(bin, name), 0o755);
  };
  exe("sudo", 'export FAKE_ROOT=1\nexec setsid -w "$@"');
  exe(
    "npx",
    `echo "npx $* | root=\${FAKE_ROOT:-0} | mirror=$(cut -f1 "${mirrors}")" >> "${trace}"
if [ "\${FAKE_ROOT:-0}" = 1 ]; then apt-get install; else sudo apt-get install; fi`,
  );
  exe(
    "apt-get",
    `n=$(( $(cat "${dir}/count" 2>/dev/null || echo 0) + 1 )); echo $n > "${dir}/count"
cp "${conf}/99playwright-no-upgrade" "${dir}/conf-at-apt-$n" 2>/dev/null || echo missing > "${dir}/conf-at-apt-$n"
exec 9>>"${lock}"
flock -n 9 || { echo "E: Could not get lock ${lock}" >&2; echo "apt-get #$n: lock busy" >> "${trace}"; exit 100; }
case "${mode}" in
  ok) ;;
  fail) exit 2 ;;
  stall) sleep 60 ;;
  stall-leak) setsid sleep 60 < /dev/null > /dev/null 2>&1 & sleep 60 ;;
  stall-then-ok) [ $n -eq 1 ] && sleep 60 ;;
esac
touch "${archives}/libnss3_$n.deb"`,
  );
  exe("dpkg", `echo "dpkg $*" >> "${trace}"`);
  exe("pgrep", `{ /usr/bin/pgrep "$@" || true; } | grep -F -- "${dir}" | grep -vF -- "${bin}/pgrep" || true`);
  const env: NodeJS.ProcessEnv = {
    PATH: `${bin}:/usr/bin:/bin`,
    NODE_ENV: "test",
    HOME: dir,
    PW_DEB_CACHE_DIR: cache,
    APT_ARCHIVES_DIR: archives,
    APT_CONF_DIR: conf,
    APT_MIRROR_FILES: `${mirrors} ${path.join(dir, "absent.sources")}`,
    APT_LOCK_FILES: lock,
    PW_DEPS_FIRST_TIMEOUT: "1",
    PW_DEPS_RETRY_TIMEOUT: "2",
    PW_DEPS_KILL_AFTER: "1",
    PW_DEPS_SETTLE_SECONDS: "2",
  };
  const run = (args: string[] = []) => {
    const started = Date.now();
    const r = spawnSync("bash", [SCRIPT, ...args], { encoding: "utf8", timeout: 90_000, env });
    const calls = existsSync(trace) ? readFileSync(trace, "utf8").trim().split("\n") : [];
    const ls = (d: string) => (existsSync(d) ? readdirSync(d).sort() : []);
    const alive = spawnSync("pgrep", ["-a", "-f", dir], { encoding: "utf8" }).stdout.trim();
    const lockHeld = spawnSync("fuser", [lock]).status === 0;
    return { ...r, ms: Date.now() - started, calls, archives: ls(archives), cache: ls(cache), mirror: readFileSync(mirrors, "utf8"), alive, lockHeld };
  };
  return { dir, lock, run };
}

describe.skipIf(process.platform !== "linux")("playwright-system-deps.sh: cached, bounded INSIDE sudo, retried once on a clean apt", () => {
  it("a healthy install runs once, inside sudo, keeps the mirror, and saves the .debs for the cache", () => {
    const r = setup("ok").run();
    expect(r.status, r.stderr).toBe(0);
    expect(r.calls).toEqual(["npx playwright install-deps chromium | root=1 | mirror=http://azure.archive.ubuntu.com/ubuntu/"]);
    expect(r.mirror).toContain("azure.archive.ubuntu.com");
    expect(r.cache).toEqual(["libnss3_1.deb"]);
  });

  it("apt is told never to upgrade a package the image already has, BEFORE the first install runs (4 mesa upgrades stalled 6 jobs on 18 Nov)", () => {
    const h = setup("ok");
    const r = h.run();
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(path.join(h.dir, "conf-at-apt-1"), "utf8").trim()).toBe('APT::Get::Upgrade "false";');
  });

  it("the retry's mirror switch really switches a regional (ec2) mirror, not only azure", () => {
    const r = setup("stall-then-ok", [], "http://us-east-2.ec2.archive.ubuntu.com/ubuntu/").run();
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.calls[0]).toContain("mirror=http://us-east-2.ec2.archive.ubuntu.com/ubuntu/");
    expect(r.calls[r.calls.length - 1]).toContain("mirror=http://archive.ubuntu.com/ubuntu/");
  }, 120_000);

  it("the mirror rewrite is idempotent and leaves security and other hosts alone", () => {
    const h = setup("stall-then-ok", [], "http://archive.ubuntu.com/ubuntu/");
    const r = h.run();
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.mirror).toContain("http://archive.ubuntu.com/ubuntu/");
    expect(r.mirror).not.toContain("archive.archive");
  }, 120_000);

  it("cached .debs are put where apt looks BEFORE the install runs", () => {
    const r = setup("ok", ["libgbm1_1.deb", "libnss3_0.deb"]).run();
    expect(r.status, r.stderr).toBe(0);
    expect(r.archives).toEqual(expect.arrayContaining(["libgbm1_1.deb", "libnss3_0.deb"]));
    expect(r.stdout).toContain("restored 2 cached .deb file(s)");
  });

  it("a STALLED privileged apt is killed within the bound and releases its lock; dpkg is repaired; the retry runs on archive.ubuntu.com", () => {
    const r = setup("stall-then-ok").run();
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.calls).toEqual([
      "npx playwright install-deps chromium | root=1 | mirror=http://azure.archive.ubuntu.com/ubuntu/",
      "dpkg --configure -a",
      "npx playwright install-deps chromium | root=1 | mirror=http://archive.ubuntu.com/ubuntu/",
    ]);
    expect(r.calls.join("\n"), "the retry never met a held lock").not.toContain("lock busy");
    expect(r.alive, "no apt process from the stalled attempt survives").toBe("");
    expect(r.lockHeld).toBe(false);
    expect(r.cache).toEqual(["libnss3_2.deb"]);
    expect(r.ms, "1 s limit + 1 s kill-after, not the 60 s stall").toBeLessThan(15_000);
  }, 120_000);

  it("a stall that outlasts the retry fails the step, bounded, and leaves nothing running", () => {
    const r = setup("stall").run();
    expect(r.status).not.toBe(0);
    expect(r.calls.filter((c) => c.startsWith("npx"))).toHaveLength(2);
    expect(r.alive).toBe("");
    expect(r.lockHeld).toBe(false);
    expect(r.ms).toBeLessThan(20_000);
  }, 120_000);

  it("a lock still held after the kill window FAILS LOUDLY and never retries into it", () => {
    const t = setup("stall-leak");
    const r = t.run();
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("::error::apt is still busy 2s after the timed-out install was killed; not retrying into a held lock:");
    expect(r.stdout).toContain(`lock held: ${t.lock}`);
    expect(r.calls.filter((c) => c.startsWith("npx")), "no retry").toHaveLength(1);
    expect(r.calls, "no dpkg repair while apt is busy").not.toContain("dpkg --configure -a");
  }, 120_000);

  const decoy = (where: string) => {
    mkdirSync(where, { recursive: true });
    const exe = path.join(where, "apt-get");
    copyFileSync("/usr/bin/sleep", exe);
    chmodSync(exe, 0o755);
    const child = spawn(exe, ["120"], { stdio: "ignore", detached: true });
    child.unref();
    return child;
  };

  it("an apt-get belonging to ANOTHER tenant of the host does not make the stall test refuse to retry", () => {
    const foreign = mkdtempSync(path.join(tmpdir(), "hone-pw-deps-foreign-"));
    const child = decoy(foreign);
    try {
      const r = setup("stall-then-ok").run();
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(r.calls.filter((c) => c.startsWith("npx"))).toHaveLength(2);
    } finally {
      if (child.pid) process.kill(child.pid, "SIGKILL");
      rmSync(foreign, { recursive: true, force: true });
    }
  }, 120_000);

  it("CONTROL: an apt-get of THIS test that outlives the kill window still fails loudly (the scope hides only foreign processes)", () => {
    const t = setup("stall-then-ok");
    decoy(path.join(t.dir, "decoy"));
    const r = t.run();
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("::error::apt is still busy 2s after the timed-out install was killed; not retrying into a held lock:");
    expect(r.calls.filter((c) => c.startsWith("npx")), "no retry").toHaveLength(1);
  }, 120_000);

  it("`webkit` installs WebKit's packages through the same bounded path (HON-62)", () => {
    const r = setup("ok").run(["webkit"]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.calls).toEqual(["npx playwright install-deps webkit | root=1 | mirror=http://azure.archive.ubuntu.com/ubuntu/"]);
  });

  it("an unknown browser fails before apt is touched", () => {
    const r = setup("ok").run(["firefox"]);
    expect(r.status).toBe(2);
    expect(r.stdout).toContain("unknown browser 'firefox'");
    expect(r.calls).toEqual([]);
  });

  it("a NON-timeout failure is returned as-is: no mirror switch, no retry", () => {
    const r = setup("fail").run();
    expect(r.status).toBe(2);
    expect(r.calls).toHaveLength(1);
    expect(r.mirror).toContain("azure.archive.ubuntu.com");
  });
});
