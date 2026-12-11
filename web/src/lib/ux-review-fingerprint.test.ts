import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

// scripts/ux-review-fingerprint.sh, `current` mode only, run as a copy in a throwaway git repo: the
// fingerprint /ux-audit compares to skip a run. It never runs `record` here, so the real last-run
// state is never touched.

const SCRIPT = path.resolve("../scripts/ux-review-fingerprint.sh");
// CR-228: library files that decide what users read, which a change to alone used to leave UNCHANGED.
const UI_LIB = ["renewal-memo-pdf", "stage", "submission", "renewal-compare", "format", "time", "text", "quote-drift"];

function repo() {
  const root = mkdtempSync(path.join(tmpdir(), "ux-fingerprint-"));
  const git = (...args: string[]) => assert.equal(spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...args], { cwd: root }).status, 0);
  const write = (file: string, text: string) => { mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); writeFileSync(path.join(root, file), text); };
  git("init", "-q");
  mkdirSync(path.join(root, "scripts"));
  copyFileSync(SCRIPT, path.join(root, "scripts/ux-review-fingerprint.sh"));
  write("web/src/app/page.tsx", "export default function Page() {}\n");
  write("web/src/lib/persistence.ts", "// backend only\n");
  for (const f of UI_LIB) write(`web/src/lib/${f}.ts`, `// ${f}\n`);
  git("add", "-A");
  git("commit", "-qm", "start");
  const current = () => {
    const r = spawnSync("bash", [path.join(root, "scripts/ux-review-fingerprint.sh"), "current"], { cwd: root, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  return { write, git, current, done: () => rmSync(root, { recursive: true, force: true }) };
}

test("a change to a file that decides what users read changes the fingerprint (CR-228)", () => {
  const r = repo();
  try {
    for (const f of UI_LIB) {
      const before = r.current();
      r.write(`web/src/lib/${f}.ts`, `// ${f}, reworded\n`);
      assert.notEqual(r.current(), before, `${f}.ts edited`);
      r.git("commit", "-qam", f);
    }
  } finally {
    r.done();
  }
});

test("a backend-only change leaves the fingerprint alone", () => {
  const r = repo();
  try {
    const before = r.current();
    r.write("web/src/lib/persistence.ts", "// backend only, changed\n");
    assert.equal(r.current(), before);
    r.write("web/src/app/page.tsx", "export default function Page() { return null; }\n");
    assert.notEqual(r.current(), before, "a page edit still counts");
  } finally {
    r.done();
  }
});
