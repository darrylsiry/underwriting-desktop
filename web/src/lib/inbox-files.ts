import fs from "node:fs";
import path from "node:path";

/**
 * The broker drop folder: one sub-folder per submission, holding the files the broker sent.
 * Pure filesystem helpers (no DB, no path aliases) so node --test can import them directly.
 */

/** CR-229: someone else stored this folder's submission first, so trying again can only fail the same way. */
export class AlreadyPickedUp extends Error {
  constructor(folder: string) {
    super(`${folder} was already picked up from the inbox`);
    this.name = "AlreadyPickedUp";
  }
}

export type InboxFile = { name: string; size: number; contentType: string };
/** `skipped`: what's in the folder but won't be sent, each as "name (why)" (CR-211). */
export type InboxFolder = { folder: string; title: string; files: InboxFile[]; receivedAt: Date; skipped: string[] };

const CONTENT_TYPES: Record<string, string> = {
  ".pdf": "application/pdf",
  ".eml": "message/rfc822",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".txt": "text/plain",
};

/**
 * Folder and file names are path segments chosen by whoever fills the drop folder. CR-211: refuse only what could reach
 * outside it or hide in it (a separator, `..`, a control character, a leading dot, which is also how a folder still
 * being written stays unlisted, CR-128) and names too long to be one; a broker's `Loss Runs (2024).pdf` is fine.
 */
export const isSafeName = (name: string) =>
  name.trim() !== "" && name.length <= 200 && !name.startsWith(".") && !name.includes("..") && !/[/\\\p{Cc}]/u.test(name);

export const contentTypeFor = (filename: string) =>
  CONTENT_TYPES[path.extname(filename).toLowerCase()] ?? "application/octet-stream";

const ACRONYMS = new Set(["gc", "hvac", "llc", "inc", "hoa", "mep", "usa"]);

/** "09-rio-bravo-concrete" -> "Rio Bravo Concrete" (a leading case number, or a generated folder's YYYYMMDD-HHMM stamp, is dropped). */
export function folderTitle(folder: string): string {
  return folder
    .replace(/^\d{8}-\d{4}[-_ ]+/, "")
    .replace(/^\d+[-_ ]+/, "")
    .split(/[-_ ]+/)
    .filter(Boolean)
    .map((w) => (ACRONYMS.has(w.toLowerCase()) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1)))
    .join(" ");
}

/** The drop folder: SUBMISSION_INBOX_DIR, else the repo's samples (local dev), else ./inbox (Docker image). */
export function inboxDir(cwd = process.cwd(), env: Record<string, string | undefined> = process.env): string {
  if (env.SUBMISSION_INBOX_DIR) return path.resolve(cwd, env.SUBMISSION_INBOX_DIR);
  const samples = path.resolve(cwd, "..", "samples", "submissions");
  return fs.existsSync(samples) ? samples : path.resolve(cwd, "inbox");
}

/** Why an entry in the drop folder or one of its folders can't be used, or null; a hidden one (leading dot) isn't reported. */
function unusable(entry: fs.Dirent, want: "folder" | "file"): string | null {
  if (entry.isSymbolicLink()) return "a link";
  if (want === "file" && entry.isDirectory()) return "a folder";
  if (want === "file" ? !entry.isFile() : !entry.isDirectory()) return `not a ${want}`;
  return isSafeName(entry.name) ? null : "its name can't be used";
}

const reported = new Set<string>();
/** CR-211: a submission folder the inbox can't list is named in the log once, for whoever fills the drop folder. */
function reportSkipped(dir: string, name: string, why: string) {
  const key = JSON.stringify([dir, name, why]);
  if (reported.has(key)) return;
  reported.add(key);
  console.warn(`[inbox] ${JSON.stringify(name)} in ${dir} isn't listed: ${why}`);
}

/** Every submission folder with at least one readable document, newest first. */
export function readInbox(dir: string): InboxFolder[] {
  if (!fs.existsSync(dir)) return [];
  const folders: InboxFolder[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    // Hidden entries and loose files were never submissions; anything else that looks like one and can't be used is reported.
    if (entry.name.startsWith(".") || entry.isFile()) continue;
    const why = unusable(entry, "folder");
    if (why) { reportSkipped(dir, entry.name, why); continue; }
    const { files, skipped } = readFolderFiles(dir, entry.name);
    if (!files.length) {
      if (skipped.length) reportSkipped(dir, entry.name, `none of its files can be sent: ${skipped.join(", ")}`);
      continue;
    }
    const receivedAt = new Date(Math.max(...files.map((f) => fs.statSync(path.join(dir, entry.name, f.name)).mtimeMs)));
    folders.push({ folder: entry.name, title: folderTitle(entry.name), files, receivedAt, skipped });
  }
  return folders.sort((a, b) => b.folder.localeCompare(a.folder));
}

function readFolderFiles(dir: string, folder: string): { files: InboxFile[]; skipped: string[] } {
  const files: InboxFile[] = [];
  const skipped: string[] = [];
  for (const f of fs.readdirSync(path.join(dir, folder), { withFileTypes: true })) {
    if (f.name.startsWith(".")) continue;   // .DS_Store and the like
    const why = unusable(f, "file");
    if (why) skipped.push(`${f.name} (${why})`);
    else files.push({ name: f.name, size: fs.statSync(path.join(dir, folder, f.name)).size, contentType: contentTypeFor(f.name) });
  }
  return { files: files.sort((a, b) => a.name.localeCompare(b.name)), skipped: skipped.sort() };
}

/** Load one folder's documents as File objects, ready for the same path an upload takes. */
export function loadFolder(dir: string, folder: string, maxBytes: number): File[] {
  if (!isSafeName(folder)) throw new Error("Not an inbox folder");
  const full = path.join(dir, folder);
  // lstat: a folder that is a link to somewhere else isn't in the inbox, wherever it points (CR-211).
  if (path.dirname(full) !== path.resolve(dir) || !fs.existsSync(full) || !fs.lstatSync(full).isDirectory()) {
    throw new Error(`${folder} is no longer in the inbox`);
  }
  const { files } = readFolderFiles(dir, folder);
  if (!files.length) throw new Error(`${folder} has no documents`);
  if (files.reduce((n, f) => n + f.size, 0) > maxBytes) throw new Error(`${folder} is larger than ${maxBytes / 1024 / 1024} MB`);
  return files.map((f) => new File([fs.readFileSync(path.join(full, f.name))], f.name, { type: f.contentType }));
}
