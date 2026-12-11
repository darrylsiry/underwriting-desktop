import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

// scripts/fly-users.sh run as a copy in a throwaway git repo, with a stand-in `fly` and a PATH of only
// that stand-in and the system directories, so the real flyctl (Homebrew's) can't be found and neither
// the live logins nor this checkout's .fly-credentials are ever touched.

const SCRIPT = path.resolve("../scripts/fly-users.sh");
const FLY_STUB = `#!/bin/sh
printf '%s\\n' "$*" >> "$FLY_STUB_LOG"
cat > /dev/null
exit 0
`;

function addUsers(credentials: string, names: string[]) {
  const root = mkdtempSync(path.join(tmpdir(), "fly-users-"));
  try {
    const log = path.join(root, ".fly-calls");
    const env = { PATH: `${path.join(root, ".bin")}:/usr/bin:/bin`, HOME: root, FLY_STUB_LOG: log, FLY_PREFIX: "stub-only" } as unknown as NodeJS.ProcessEnv;
    assert.equal(spawnSync("git", ["init", "-q"], { cwd: root, env }).status, 0);
    for (const d of ["scripts", ".bin"]) mkdirSync(path.join(root, d));
    copyFileSync(SCRIPT, path.join(root, "scripts/fly-users.sh"));
    writeFileSync(path.join(root, ".bin/fly"), FLY_STUB, { mode: 0o755 });
    writeFileSync(log, "");
    writeFileSync(path.join(root, ".fly-credentials"), credentials);
    const r = spawnSync("bash", [path.join(root, "scripts/fly-users.sh"), ...names], { cwd: root, env, encoding: "utf8" });
    const lines = readFileSync(path.join(root, ".fly-credentials"), "utf8").trim().split("\n");
    return { status: r.status, out: `${r.stdout}\n${r.stderr}`, names: lines.map((l) => l.split("=")[0]), calls: readFileSync(log, "utf8") };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("a dot in a new login is a dot, not 'any character' (CR-233)", () => {
  const r = addUsers("url=https://stub.example\naxb=pw\n", ["a.b"]);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /added a\.b/);
  assert.doesNotMatch(r.out, /already exists/);
  assert.deepEqual(r.names, ["url", "axb", "a.b"]);
  assert.match(r.calls, /^secrets import -a stub-only-web$/m);
});

test("a login that exists, or one that only starts the same way, is matched on its whole name", () => {
  const r = addUsers("url=https://stub.example\nunderwriter1=pw\n", ["underwriter1", "underwriter"]);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /underwriter1 already exists/);
  assert.match(r.out, /added underwriter\n/);
  assert.deepEqual(r.names, ["url", "underwriter1", "underwriter"]);
});
