# Production-apply signing (Sam's Mac only)

The `production apply evidence` check (`.github/workflows/production-apply-evidence.yml`)
accepts a `hone/production-apply` status only when it carries an ed25519 signature
over `<head sha>|<versions>|<read time>` that verifies against the public key
pinned in that workflow. The private key exists only in the login keychain of
Sam's Mac. No agent host, CI job, secret store or repository file ever holds it,
so an agent acting with Sam's GitHub identity can post a status but cannot sign
one.

The signature closes forgery, not replacement. Each PR run uses the gate from
the PR's base branch, so anyone acting with Sam's GitHub identity can retarget a
PR to a branch with a weaker copy, let it pass, retarget back and re-run the
passing run (a re-run keeps its original base). Two things catch that: the same
workflow re-verifies every merged PR's signed status on each push to main and
fails loudly; and Sam's exact-head sign-off on any workflow or ruleset change. A
push run uses the merged commit's copy of the workflow, so a PR that edits the
workflow is checked by its own copy: Sam's sign-off is the only guard there. The ruleset proposal
(`docs/engineering/proposals/production-apply-evidence-rulesets.md`) narrows the
gap further but cannot close it, because the same identity can edit rulesets.

## One-time setup

Needs Node 18 or later on the Mac (`node --version`). Save the block below as
`~/hone-signing-setup.zsh`, then run `/bin/zsh -n ~/hone-signing-setup.zsh && /bin/zsh ~/hone-signing-setup.zsh`.
It writes two small scripts to `~/hone-signing/`, generates the key pair in
Node's crypto (the same library the check verifies with), stores the private key
in the login keychain (service `hone-production-apply`, account `hone`) through
`security -i` on stdin, so the key never appears in a process argument or a
file, reads it back, proves it matches, and prints the public key. It refuses
to replace an existing key. The key is stored with an EMPTY trusted-application
list (`-T ""`), so macOS asks for confirmation on EVERY read, including the
read-back during setup. That confirmation is part of setup, not optional: it is
what stops another process running as you (an agent included) from reading the
key silently.

```zsh
set -eu
mkdir -p ~/hone-signing
cat > ~/hone-signing/setup.mjs <<'SETUP_JS'
import { generateKeyPairSync, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { spawnSync, execFileSync } from "node:child_process";
const ACCOUNT = "hone", SERVICE = "hone-production-apply";
if (spawnSync("security", ["find-generic-password", "-a", ACCOUNT, "-s", SERVICE], { stdio: "ignore" }).status === 0) {
  console.error("A hone-production-apply key already exists in the keychain; not replacing it.");
  process.exit(1);
}
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const der = privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
const put = spawnSync("security", ["-i"], { input: `add-generic-password -a ${ACCOUNT} -s ${SERVICE} -T "" -w ${der}\n`, stdio: ["pipe", "inherit", "inherit"] });
if (put.status !== 0) { console.error("Could not store the key in the login keychain."); process.exit(1); }
console.log("macOS should now ask to allow access to hone-production-apply. Click Allow (never Always Allow).");
const back = execFileSync("security", ["find-generic-password", "-a", ACCOUNT, "-s", SERVICE, "-w"], { encoding: "utf8" }).trim();
const key = createPrivateKey({ key: Buffer.from(back, "base64"), format: "der", type: "pkcs8" });
const spki = publicKey.export({ format: "der", type: "spki" }).toString("base64");
const probe = Buffer.from("hone-production-apply self-check");
if (!verify(null, probe, createPublicKey({ key: Buffer.from(spki, "base64"), format: "der", type: "spki" }), sign(null, probe, key))) {
  console.error("The stored key does not match the public key; stop and tell OPS."); process.exit(1);
}
console.log(`Stored. Public key for the workflow's PUBLIC_KEY line:\n${spki}`);
SETUP_JS
cat > ~/hone-signing/sign.mjs <<'SIGN_JS'
import { createPrivateKey, sign } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
const payload = process.argv[2] ?? "";
const m = /^([0-9a-f]{40})\|([0-9]{4}(?:,[0-9]{4})*)\|([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z)$/.exec(payload);
if (!m) { console.error("That is not a production-apply payload: <head sha>|<versions>|<read time>."); process.exit(1); }
console.log(`head sha:  ${m[1]}\nversions:  ${m[2]}\nread at:   ${m[3]}`);
const rl = createInterface({ input: process.stdin, output: process.stdout });
const answer = (await rl.question("Production lists exactly these versions and you approved the apply. Sign? [y/N] ")).trim();
rl.close();
if (answer !== "y") { console.error("Not signed."); process.exit(1); }
const der = execFileSync("security", ["find-generic-password", "-a", "hone", "-s", "hone-production-apply", "-w"], { encoding: "utf8" }).trim();
const key = createPrivateKey({ key: Buffer.from(der, "base64"), format: "der", type: "pkcs8" });
console.log(`Signature (give this to OPS):\n${sign(null, Buffer.from(payload), key).toString("base64url")}`);
SIGN_JS
node ~/hone-signing/setup.mjs
```

If the setup reports that it could not store the key, or that the stored key
does not match, stop and tell OPS; do not work around it.

**UNVERIFIED-ON-MAC.** The `security -i` step, the `-T ""` flag and the zsh
block were tested on Linux against a stand-in for `security`, not on macOS, so
the first run is their first real test. Confirm the prompt twice:

1. During setup, a dialog must ask to allow access to `hone-production-apply`
   before "Stored." prints.
2. After setup, run `security find-generic-password -a hone -s hone-production-apply -w >/dev/null`
   in Terminal. A dialog must appear again; click Deny.

If no dialog appears at either step, stop: run
`security delete-generic-password -a hone -s hone-production-apply`, do not pin
the public key, and tell OPS. A key that any process can read without a prompt
must not be used. Always answer the dialog with Allow or Deny, never "Always
Allow": that adds `security` to the trusted list and every later read is silent
again. The dialog names `security`, not the program that called it, so allow it
only right after you started `sign.mjs` yourself.

Keep `~/hone-signing/` as installed. Never re-install it from a checkout without
reading the diff first: these two files are the only code that touches the key.

## Where the public key goes

The setup prints one line such as `MCowBQYDK2VwAyEA...=`. It replaces the empty
string on the `const PUBLIC_KEY = "";` line of
`.github/workflows/production-apply-evidence.yml`, in its own PR. That PR changes
a workflow, so it needs Sam's sign-off; before signing off, compare the key in
the diff with the one the setup printed. Until it merges, the check holds every
apply-first PR. The public key is not secret.

## Signing an apply

1. OPS runs `node scripts/ops/post-production-apply-status.mjs --pr N --sha HEAD --project-ref REF`.
   After a read-only production read it prints one payload line.
2. On the Mac: `node ~/hone-signing/sign.mjs '<payload>'`. It shows the head SHA,
   the versions and the read time, asks before signing, and prints the signature.
   Sign only after the apply you approved, for exactly those versions.
3. OPS posts it: `node scripts/ops/post-production-apply-status.mjs --pr N --sha HEAD --payload '<payload>' --signature <signature>`,
   then edits the PR description, which starts a fresh `production apply evidence`
   run. A re-run would reuse the gate and key of the run's original base commit.

## Losing or replacing the key

`security delete-generic-password -a hone -s hone-production-apply` removes it.
Run the setup again and pin the new public key in a new PR. Fresh PR runs whose
base has the new key reject statuses signed by the old key. A re-run of an older
run still uses the key from that run's original base, so it can still accept an
old signature; the post-merge check on main verifies against the key in the
merged commit, which is the new key once its PR has merged, so a later merge that
relied on the old key fails there.
