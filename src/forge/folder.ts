// Folders on this computer, such as a git checkout.
//
// Where the browser has the File System Access API (Chromium), Vienna keeps
// a handle to the folder, reads it fresh each time, and saves edits into the
// files themselves, so `git status` sees them. Reopening it later asks the
// browser for permission again, which needs a click.
//
// Elsewhere (Firefox, Safari) a page can only read a folder the person
// picks, once. Vienna copies its proof files into the browser, and edits
// stay in the browser as they do for repositories; "Download this file"
// takes one back out.

import { i18n } from "../i18n";
import { type FolderRecord, getFolder, putFolder } from "../store";
import { ForgeError } from "./http";
import type { RepoSnapshot, TreeFile } from "./readers";
import type { Source } from "./source";
import {
  isListed,
  isPluginFile,
  isProofFile,
  MANIFEST,
  withManifest,
} from "./spec";

/** Folders that never hold a project's own proofs. */
const SKIP = new Set([
  "node_modules",
  "dist",
  "target",
  "zig-out",
  "zig-pkg",
]);
const skipped = (name: string) => name.startsWith(".") || SKIP.has(name);

const PREFIX = "folder:";
export const folderText = (id: string) => `${PREFIX}${id}`;
export const folderId = (text: string) =>
  text.startsWith(PREFIX) ? text.slice(PREFIX.length) : null;

// The parts of the File System Access API used here, which TypeScript's DOM
// library doesn't declare yet.
type Permission = "granted" | "denied" | "prompt";
interface DirectoryHandle extends FileSystemDirectoryHandle {
  queryPermission?(options: { mode: "readwrite" }): Promise<Permission>;
  requestPermission?(options: { mode: "readwrite" }): Promise<Permission>;
}
type Picker = (options: {
  id?: string;
  mode: "readwrite";
}) => Promise<FileSystemDirectoryHandle>;

const picker = (): Picker | undefined =>
  (window as unknown as { showDirectoryPicker?: Picker }).showDirectoryPicker;

/** Whether this browser can save edits into a folder. */
export const canWriteFolders = () => Boolean(picker());

const newId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");

/**
 * Ask the person for a folder, and remember it. Returns its id, or null if
 * they cancelled. Must run from a click or key press.
 */
export async function pickFolder(): Promise<string | null> {
  const pick = picker();
  if (pick) {
    let handle: FileSystemDirectoryHandle;
    try {
      handle = await pick({ id: "vienna", mode: "readwrite" });
    } catch (error) {
      if ((error as DOMException).name === "AbortError") return null;
      throw error;
    }
    return rememberHandle(handle);
  }
  return copyFromInput();
}

/** Remember a folder handle (also how the tests open one). */
export async function rememberHandle(
  handle: FileSystemDirectoryHandle,
): Promise<string> {
  const id = newId();
  await putFolder({ id, name: handle.name, handle });
  return id;
}

/** Read a picked folder's proof files through a directory input. */
function copyFromInput(): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const input = document.createElement("input");
    input.type = "file";
    input.webkitdirectory = true;
    input.addEventListener("cancel", () => resolve(null));
    input.addEventListener("change", () => {
      copyFiles([...(input.files ?? [])]).then(resolve, reject);
    });
    input.click();
  });
}

/** Beyond proof files, the most a copy keeps of one file. */
const COPY_LIMIT = 1_000_000;
/** The same, for a file of a plugin of its own. */
const PLUGIN_COPY_LIMIT = 25 * 2 ** 20;

/**
 * Copy a folder's file list (webkitRelativePath): its proof files and
 * manifest, and its other text files up to COPY_LIMIT, which a plugin may
 * declare a type for; and its own plugins' files, as bytes. There's no
 * going back to the folder for them later.
 */
export async function copyFiles(list: File[]): Promise<string | null> {
  if (!list.length) return null;
  const name = list[0]?.webkitRelativePath.split("/")[0] || "folder";
  const files: NonNullable<FolderRecord["files"]> = [];
  const utf8 = new TextDecoder("utf-8", { fatal: true });
  for (const file of list) {
    const parts = file.webkitRelativePath.split("/").slice(1);
    const path = parts.join("/");
    if (isPluginFile(path)) {
      if (file.size > PLUGIN_COPY_LIMIT) continue;
      const bytes = new Uint8Array(await file.arrayBuffer());
      files.push({ path, text: "", bytes });
      continue;
    }
    if (!isListed(path) || parts.slice(0, -1).some(skipped)) continue;
    if (isProofFile(path) || parts.at(-1) === MANIFEST) {
      files.push({ path, text: await file.text() });
      continue;
    }
    if (file.size > COPY_LIMIT) continue;
    try {
      files.push({ path, text: utf8.decode(await file.arrayBuffer()) });
    } catch {
      // Not text.
    }
  }
  const id = newId();
  await putFolder({ id, name, files, copiedAt: Date.now() });
  return id;
}

/** The id git would give these contents. */
export async function blobSha(text: string): Promise<string> {
  const content = new TextEncoder().encode(text);
  const header = new TextEncoder().encode(`blob ${content.length}\0`);
  const bytes = new Uint8Array(header.length + content.length);
  bytes.set(header);
  bytes.set(content, header.length);
  const digest = await crypto.subtle.digest("SHA-1", bytes);
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

/**
 * A folder's proof files and manifest, read into `out`; its other files'
 * paths into `others`, read only if a plugin declares their type.
 */
async function walk(
  dir: DirectoryHandle,
  prefix: string,
  out: Map<string, string>,
  others: string[],
): Promise<void> {
  for await (const entry of dir.values()) {
    const path = prefix + entry.name;
    if (entry.kind === "directory") {
      if (!skipped(entry.name) && isListed(path))
        await walk(entry as DirectoryHandle, `${path}/`, out, others);
    } else if (!isListed(path)) continue;
    else if (isProofFile(path) || entry.name === MANIFEST) {
      const file = await (entry as FileSystemFileHandle).getFile();
      out.set(path, await file.text());
    } else others.push(path);
  }
}

/** The checked-out branch, from `.git/HEAD`, if the folder is a checkout. */
async function gitBranch(
  dir: FileSystemDirectoryHandle,
): Promise<string | null> {
  try {
    const git = await dir.getDirectoryHandle(".git");
    const head = (
      await (await (await git.getFileHandle("HEAD")).getFile()).text()
    ).trim();
    const ref = head.match(/^ref: refs\/heads\/(.+)$/);
    return ref ? (ref[1] as string) : head.slice(0, 7);
  } catch {
    return null;
  }
}

async function writeFile(
  root: FileSystemDirectoryHandle,
  path: string,
  text: string,
  options: { create?: boolean } = {},
): Promise<void> {
  const parts = path.split("/");
  const name = parts[parts.length - 1] as string;
  let dir = root;
  // A new file, perhaps in new folders, is created as it's first written.
  for (const part of parts.slice(0, -1))
    dir = await dir.getDirectoryHandle(part, { create: true });
  if (options.create) {
    // Never over a file already there, one Vienna didn't list (in a
    // skipped folder, or made since) or one differing only in case.
    const exists = await dir.getFileHandle(name).then(
      () => true,
      () => false,
    );
    if (exists)
      throw new Error(
        i18n.t("the folder already has a file {path}", { path }),
      );
  }
  const file = await dir.getFileHandle(name, { create: true });
  const stream = await file.createWritable();
  await stream.write(text);
  await stream.close();
}

/** A file's text now, or null if it isn't there. */
async function readFile(
  root: FileSystemDirectoryHandle,
  path: string,
): Promise<string | null> {
  return (await fileAt(root, path))?.text() ?? null;
}

/** A file's bytes now, or null if it isn't there. */
async function readFileBytes(
  root: FileSystemDirectoryHandle,
  path: string,
): Promise<Uint8Array | null> {
  const file = await fileAt(root, path);
  return file ? new Uint8Array(await file.arrayBuffer()) : null;
}

/** A file in the folder now, or null if it isn't there. */
async function fileAt(
  root: FileSystemDirectoryHandle,
  path: string,
): Promise<File | null> {
  const parts = path.split("/");
  try {
    let dir = root;
    for (const part of parts.slice(0, -1))
      dir = await dir.getDirectoryHandle(part);
    const handle = await dir.getFileHandle(parts[parts.length - 1] as string);
    return await handle.getFile();
  } catch (error) {
    // Gone, or a folder in its place.
    const name = (error as DOMException).name;
    if (name === "NotFoundError" || name === "TypeMismatchError") return null;
    throw error;
  }
}

/** Delete a file (a new one, discarded). Its folders stay. */
async function removeFile(
  root: FileSystemDirectoryHandle,
  path: string,
): Promise<void> {
  const parts = path.split("/");
  let dir = root;
  for (const part of parts.slice(0, -1))
    dir = await dir.getDirectoryHandle(part);
  await dir.removeEntry(parts[parts.length - 1] as string);
}

/** A remembered folder that needs a click before it can be read again. */
export class NeedsPermission extends Error {
  constructor(
    readonly folder: string,
    readonly grant: () => Promise<boolean>,
  ) {
    super(
      i18n.t("Vienna needs your permission to open {folder} again.", {
        folder,
      }),
    );
  }
}

export async function folderSource(id: string): Promise<Source> {
  const record = await getFolder(id);
  if (!record) {
    throw new ForgeError(
      i18n.t(
        "This browser doesn't remember that folder any more. Open it again.",
      ),
      "not-found",
    );
  }
  const handle = record.handle as DirectoryHandle | undefined;
  if (handle) {
    const state =
      (await handle.queryPermission?.({ mode: "readwrite" })) ?? "granted";
    if (state !== "granted") {
      throw new NeedsPermission(
        record.name,
        async () =>
          (await handle.requestPermission?.({ mode: "readwrite" })) ===
          "granted",
      );
    }
  }
  return sourceOf(record);
}

function sourceOf(record: FolderRecord): Source {
  const handle = record.handle as DirectoryHandle | undefined;
  let texts = new Map<string, string>();
  /** A copy's plugins' files. */
  const copied = new Map(
    (record.files ?? []).flatMap((f) => (f.bytes ? [[f.path, f.bytes]] : [])),
  );
  const source: Source = {
    key: folderText(record.id),
    title: record.name,
    text: folderText(record.id),
    recentLabel: handle
      ? i18n.t(
          "{name} (folder)",
          { name: record.name },
          {
            comment: "A folder on this computer, in the list of recent ones.",
          },
        )
      : i18n.t(
          "{name} (copy of a folder)",
          { name: record.name },
          {
            comment:
              "A folder's files copied into the browser, in the list of recent ones.",
          },
        ),
    origin: handle ? "folder" : "copy",
    local: handle ? "folder" : "copy",
    cacheable: false,
    async load() {
      texts = new Map();
      const unread: string[] = [];
      let ref = i18n.t(
        "copy",
        {},
        {
          comment:
            "Shown where a branch's name goes, for a folder's files copied into the browser.",
        },
      );
      if (handle) {
        await walk(handle, "", texts, unread);
        ref =
          (await gitBranch(handle)) ??
          i18n.t(
            "folder",
            {},
            {
              comment:
                "Shown where a branch's name goes, for a folder that isn't a git checkout.",
            },
          );
      } else {
        for (const file of record.files ?? [])
          if (!file.bytes) texts.set(file.path, file.text);
      }
      const listed: TreeFile[] = [];
      for (const [path, text] of texts) {
        listed.push({ path, sha: await blobSha(text) });
      }
      const { files, manifest, others } = withManifest(listed);
      files.sort((a, b) => a.path.localeCompare(b.path));
      // Unread, so with no id yet: a folder's aren't cached by it.
      for (const path of unread) others.push({ path, sha: "" });
      others.sort((a, b) => a.path.localeCompare(b.path));
      const snapshot: RepoSnapshot = {
        spec: { host: "", owner: "", repo: record.name },
        ref,
        commit: "",
        files,
        others,
        // A folder's are read from it by their paths, unlisted.
        plugins: [...copied.keys()].map((path) => ({ path, sha: "" })),
        truncated: false,
        fetchedAt: record.copiedAt ?? Date.now(),
        ...(manifest ? { manifest } : {}),
      };
      return { snapshot };
    },
    async read(_snapshot, file) {
      // Another file, of a type a plugin declares: read when wanted.
      const text =
        texts.get(file.path) ??
        (handle
          ? ((await readFile(handle, file.path)) ?? undefined)
          : undefined);
      if (text === undefined)
        throw new ForgeError(i18n.t("{path} is gone.", { path: file.path }));
      return text;
    },
    async readBytes(_snapshot, file) {
      // Without the folder itself (a copy), only what was copied.
      const text = texts.get(file.path);
      const bytes = handle
        ? await readFileBytes(handle, file.path)
        : (copied.get(file.path) ??
          (text === undefined ? null : new TextEncoder().encode(text)));
      if (!bytes)
        throw new ForgeError(i18n.t("{path} is gone.", { path: file.path }));
      return bytes;
    },
  };
  if (handle) {
    source.write = (path, text) => writeFile(handle, path, text);
    source.create = (path) => writeFile(handle, path, "", { create: true });
    source.remove = (path) => removeFile(handle, path);
    source.peek = (path) => readFile(handle, path);
  }
  return source;
}
