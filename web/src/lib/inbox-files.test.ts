import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { contentTypeFor, folderTitle, inboxDir, isSafeName, loadFolder, readInbox } from "./inbox-files.ts";

function dropFolder(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "inbox-"));
  fs.mkdirSync(path.join(dir, "01-lone-star-electric"));
  fs.writeFileSync(path.join(dir, "01-lone-star-electric", "app.pdf"), "%PDF-1.4");
  fs.writeFileSync(path.join(dir, "01-lone-star-electric", ".DS_Store"), "x");
  fs.mkdirSync(path.join(dir, "02-empty"));
  fs.writeFileSync(path.join(dir, "stray.txt"), "not a folder");
  return dir;
}

test("folder titles drop the case number", () => {
  assert.equal(folderTitle("09-rio-bravo-concrete"), "Rio Bravo Concrete");
  assert.equal(folderTitle("acme_roofing"), "Acme Roofing");
  assert.equal(folderTitle("06-empire-builders-gc"), "Empire Builders GC");
  assert.equal(folderTitle("14-silver-state-hvac"), "Silver State HVAC");
  assert.equal(folderTitle("20261030-1432-suncoast-roofing-llc"), "Suncoast Roofing LLC", "a generated folder's stamp is dropped too");
});

test("names that could escape the drop folder are refused", () => {
  for (const bad of ["..", "../etc", "a/b", ".hidden", "", "a\\b"]) assert.equal(isSafeName(bad), false, bad);
  assert.equal(isSafeName("09-rio-bravo-concrete"), true);
});

test("content types come from the extension", () => {
  assert.equal(contentTypeFor("x.PDF"), "application/pdf");
  assert.equal(contentTypeFor("mail.eml"), "message/rfc822");
  assert.equal(contentTypeFor("x.exe"), "application/octet-stream");
});

test("the inbox lists folders with documents and skips dotfiles, empty folders and loose files", () => {
  const inbox = readInbox(dropFolder());
  assert.deepEqual(inbox.map((f) => f.folder), ["01-lone-star-electric"]);
  assert.deepEqual(inbox[0].files.map((f) => f.name), ["app.pdf"]);
  assert.equal(inbox[0].title, "Lone Star Electric");
});

test("loading a folder returns Files and refuses traversal, missing folders and oversize folders", () => {
  const dir = dropFolder();
  const [file] = loadFolder(dir, "01-lone-star-electric", 1024);
  assert.equal(file.name, "app.pdf");
  assert.equal(file.type, "application/pdf");
  assert.throws(() => loadFolder(dir, "../etc", 1024), /Not an inbox folder/);
  assert.throws(() => loadFolder(dir, "99-gone", 1024), /no longer in the inbox/);
  assert.throws(() => loadFolder(dir, "01-lone-star-electric", 4), /larger than/);
});

test("the drop folder is the env var, else repo samples, else ./inbox", () => {
  assert.equal(inboxDir("/app", { SUBMISSION_INBOX_DIR: "/data/inbox" }), "/data/inbox");
  assert.equal(inboxDir("/nowhere/web", {}), "/nowhere/web/inbox");
  const repoWeb = path.resolve(import.meta.dirname, "..", "..");
  assert.equal(inboxDir(repoWeb, {}), path.resolve(repoWeb, "..", "samples", "submissions"));
});

test("brokers' own punctuation is fine; only what could leave or hide in the drop folder is refused (CR-211)", () => {
  for (const ok of ["Loss Runs (2024).pdf", "Smith & Sons ACORD 125.pdf", "O'Brien Roofing, LLC", "Acme #2 [renewal].pdf", "Día 1.pdf"]) {
    assert.equal(isSafeName(ok), true, ok);
  }
  for (const bad of ["..", "../etc", "a/b", "a\\b", ".hidden", "", "   ", "a..b", "line\nbreak", "tab\there", "x".repeat(201)]) {
    assert.equal(isSafeName(bad), false, JSON.stringify(bad));
  }
});

test("a folder named with punctuation is listed and loads, and what it can't send is named (CR-211)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "inbox-"));
  const folder = "Smith & Sons (renewal)";
  fs.mkdirSync(path.join(dir, folder, "scans"), { recursive: true });
  fs.writeFileSync(path.join(dir, folder, "Loss Runs (2024).pdf"), "%PDF-1.4");
  fs.writeFileSync(path.join(dir, folder, ".DS_Store"), "x");
  fs.symlinkSync("/etc/hosts", path.join(dir, folder, "hosts.pdf"));
  const [listed] = readInbox(dir);
  assert.equal(listed.folder, folder);
  assert.deepEqual(listed.files.map((f) => f.name), ["Loss Runs (2024).pdf"]);
  assert.deepEqual(listed.skipped, ["hosts.pdf (a link)", "scans (a folder)"], "dotfiles stay hidden; the rest is named");
  assert.deepEqual(loadFolder(dir, folder, 1024).map((f) => f.name), ["Loss Runs (2024).pdf"]);
});

test("a folder that is a link is neither listed nor loaded (CR-211)", () => {
  const dir = dropFolder();
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), "elsewhere-"));
  fs.writeFileSync(path.join(elsewhere, "secret.pdf"), "%PDF-1.4");
  fs.symlinkSync(elsewhere, path.join(dir, "03-linked"));
  assert.deepEqual(readInbox(dir).map((f) => f.folder), ["01-lone-star-electric"]);
  assert.throws(() => loadFolder(dir, "03-linked", 1024), /no longer in the inbox/);
});
