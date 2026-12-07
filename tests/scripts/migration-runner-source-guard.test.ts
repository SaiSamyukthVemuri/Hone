import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// hone-migrate runs on the operator's Mac against production. These guards pin, from source, the properties a
// local rehearsal cannot keep proving on every change: the credentials stay in the driver's memory, the runner
// itself never talks to a database, and nothing private or Linux-only is committed in this public repository.
const DIR = path.join(process.cwd(), "scripts/ops/migration-runner");
const FILES = ["hone-migrate.zsh", "driver.exp", "stage-steps.zsh", "runner-lib.mjs"];
const src = (f: string) => readFileSync(path.join(DIR, f), "utf8");
const code = (f: string) =>
  src(f)
    .split("\n")
    .filter((l) => !/^\s*(#|\/\/)/.test(l))
    .join("\n");

describe("the credentials never leave the driver's memory", () => {
  const driver = src("driver.exp").split("\n");
  const uses = driver.map((l, i) => ({ l, i: i + 1 })).filter(({ l }) => /\$(tok|pw|ref)\b/.test(l));

  it("uses them only to mask, to check, to compare with the sealed ref and to type them into a hidden prompt", () => {
    const allowed = [
      /^\s*foreach \{v r\} \[list \$tok "<secret>" \$pw "<secret>" \$ref "<ref>"\]/,
      /^\s*if \{!\[regexp \{\^\[a-z0-9\]\+\$\} \$ref\]\} \{ set ref ""; say "STOP: /,
      /^\s*if \{\$tok eq "" \|\| \$pw eq ""\} \{ say "STOP: /,
      /^\s*if \{\$ref eq "" \|\| \[pinned_ref \$v\] ne \$ref\} \{ say "STOP: /,
      /^\s*send -- "\[expr \{\$wk eq "secret-token" \? \$tok : \$pw\}\]\\r"$/,
    ];
    const stray = uses.filter(({ l }) => !allowed.some((re) => re.test(l)));
    expect(stray).toEqual([]);
    expect(uses.length).toBe(allowed.length);
  });

  it("sends a secret only after the child's terminal echo is off", () => {
    const i = driver.findIndex((l) => l.includes('send -- "[expr {$wk eq "secret-token" ? $tok : $pw}]\\r"'));
    expect(driver[i - 1]).toMatch(/if \{!\[echo_off\]\} \{ say "STOP: .*the secret was NOT sent/);
  });

  it("reads them hidden, once, from the terminal, and clears them on every exit", () => {
    expect(src("driver.exp")).toMatch(/proc ask_hidden \{label\} \{ send_user -- \$label; stty -echo; set v \[read_line \$label\]; stty echo;/);
    expect(code("driver.exp").match(/set (tok|pw|ref) \[ask_hidden /g)).toHaveLength(3);
    expect(src("driver.exp")).toMatch(/proc clear_secrets \{\} \{ global tok pw ref; set tok ""; set pw ""; set ref "" \}/);
    expect(src("driver.exp")).toMatch(/proc bye \{code\} \{ clear_secrets; trap SIG_IGN \{SIGINT SIGTERM SIGHUP\}; exit \$code \}/);
    expect(code("driver.exp").match(/(?<![\w$-])exit (?!\$child_rc|\$rc)[^\n]*/g)).toEqual(["exit $code }"]);
  });

  it("writes every transcript line through the mask", () => {
    expect(src("driver.exp")).toMatch(/proc rec \{s\} \{ global TR; set f \[open \$TR a 0600\]; puts -nonewline \$f \[mask \$s\]; close \$f \}/);
    expect(src("driver.exp")).toMatch(/proc out \{s\} \{ set m \[mask \$s\]; rec \$m; send_user/);
    for (const l of code("driver.exp").split("\n").filter((x) => /\bputs\b/.test(x))) expect(l).not.toMatch(/\$(tok|pw|ref)\b/);
    expect(code("driver.exp")).not.toMatch(/env\((SUPABASE_|PG)[A-Z_]*\)\s*\$|(?<!un)set env\((?!LC_ALL)/);
  });

  it("the shell and node layers never read, export or store a credential", () => {
    for (const f of ["hone-migrate.zsh", "stage-steps.zsh"]) {
      const c = code(f);
      expect(c).not.toMatch(/\bread\b[^\n]*-[a-z]*s/);
      expect(c).not.toMatch(/\bexport\b/);
      expect(c).not.toMatch(/<<</);
      expect(c).not.toMatch(/SUPABASE_ACCESS_TOKEN|SUPABASE_DB_PASSWORD|PGPASSWORD/);
    }
    expect(code("runner-lib.mjs")).not.toMatch(/process\.env|readline|stdin/);
  });
});

describe("the runner itself never talks to a database", () => {
  it.each(FILES)("%s has no database client, no settings write and no transaction pooler", (f) => {
    const c = code(f);
    expect(c).not.toMatch(/\bpsql\b|db (push|query|execute|reset)|supabase (db|link|login)/i);
    expect(c).not.toMatch(/alter role|\bset (local |session )?[a-z_]+ ?(=|to)\b/i);
    expect(c).not.toMatch(/:6543/);
  });

  it("drives only the sealed scripts, whose pins it checks first", () => {
    const d = code("driver.exp");
    expect(d.match(/\bspawn\b[^\n]*/g)).toEqual(["spawn -noecho /bin/bash $cmd"]);
    expect(d).toMatch(/must \[steps verify-pins \$s \[meta \$v\]\] "\$v: the installed files are not the sealed ones"\n\s*check_ref \$v/);
  });
});

describe("nothing private and nothing Linux-only is committed", () => {
  it.each(FILES)("%s names no host, address, home path, project ref, seal or pin", (f) => {
    const c = src(f);
    expect(c.match(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g)).toBeNull();
    expect(c).not.toMatch(/\/home\/|\/Users\/|hone-handoffs|supabase\.(co|com)\b|@[a-z0-9-]+\.[a-z]{2,}/i);
    expect(c).not.toMatch(/\b[0-9a-f]{32}\b/);
    expect(c).not.toMatch(/\b[a-z]{20}\b/);
  });

  it.each(["hone-migrate.zsh", "stage-steps.zsh"])("%s uses no GNU-only flag the Mac lacks", (f) => {
    const c = code(f);
    expect(c).not.toMatch(/\bsed -i\b|readlink -f|grep -P|find [^\n]*-printf|date -d|stat -c|\bsha256sum\b|\btimeout \d|\bmapfile\b|declare -A/);
  });

  it("the driver uses no Linux-only command", () => {
    expect(code("driver.exp")).not.toMatch(/\bsha256sum\b|readlink -f|\/proc\//);
  });
});
