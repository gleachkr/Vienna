// A small in-memory file system with the promise API isomorphic-git uses,
// for a clone that lives as long as the page. Paths are absolute, with `/`.

type Node =
  | { kind: "dir" }
  | { kind: "file"; data: Uint8Array; mtime: number };

function fsError(code: string, path: string): Error {
  return Object.assign(new Error(`${code}: ${path}`), { code });
}

const normal = (path: string) =>
  `/${path
    .split("/")
    .filter((p) => p && p !== ".")
    .join("/")}`;
const parentOf = (path: string) =>
  path.slice(0, path.lastIndexOf("/")) || "/";

function stats(node: Node) {
  const file = node.kind === "file";
  const mtime = file ? node.mtime : 0;
  return {
    type: file ? "file" : "dir",
    mode: file ? 0o100644 : 0o40000,
    size: file ? node.data.length : 0,
    ino: 0,
    uid: 1,
    gid: 1,
    dev: 1,
    mtimeMs: mtime,
    ctimeMs: mtime,
    isFile: () => file,
    isDirectory: () => !file,
    isSymbolicLink: () => false,
  };
}

export class MemoryFS {
  private nodes = new Map<string, Node>([["/", { kind: "dir" }]]);

  private get(path: string): Node {
    const node = this.nodes.get(normal(path));
    if (!node) throw fsError("ENOENT", path);
    return node;
  }

  private ensureDir(path: string): void {
    const at = normal(path);
    const node = this.nodes.get(at);
    if (node?.kind === "dir") return;
    if (node) throw fsError("ENOTDIR", path);
    this.ensureDir(parentOf(at));
    this.nodes.set(at, { kind: "dir" });
  }

  readonly promises = {
    readFile: async (path: string, options?: unknown) => {
      const node = this.get(path);
      if (node.kind !== "file") throw fsError("EISDIR", path);
      const encoding =
        typeof options === "string"
          ? options
          : (options as { encoding?: string } | undefined)?.encoding;
      if (encoding === "utf8") return new TextDecoder().decode(node.data);
      const B = (
        globalThis as { Buffer?: { from(x: Uint8Array): Uint8Array } }
      ).Buffer;
      return B ? B.from(node.data) : node.data;
    },
    writeFile: async (path: string, data: Uint8Array | string) => {
      const at = normal(path);
      if (this.nodes.get(at)?.kind === "dir") throw fsError("EISDIR", path);
      this.ensureDir(parentOf(at));
      const bytes =
        typeof data === "string" ? new TextEncoder().encode(data) : data;
      this.nodes.set(at, {
        kind: "file",
        data: new Uint8Array(bytes),
        mtime: Date.now(),
      });
    },
    unlink: async (path: string) => {
      if (this.get(path).kind !== "file") throw fsError("EISDIR", path);
      this.nodes.delete(normal(path));
    },
    readdir: async (path: string) => {
      const at = normal(path);
      if (this.get(path).kind !== "dir") throw fsError("ENOTDIR", path);
      const prefix = at === "/" ? "/" : `${at}/`;
      const names = new Set<string>();
      for (const key of this.nodes.keys()) {
        if (key !== at && key.startsWith(prefix)) {
          names.add(key.slice(prefix.length).split("/")[0] as string);
        }
      }
      return [...names];
    },
    mkdir: async (path: string) => {
      if (this.nodes.has(normal(path))) throw fsError("EEXIST", path);
      this.ensureDir(path);
    },
    rmdir: async (path: string) => {
      const at = normal(path);
      if (this.get(path).kind !== "dir") throw fsError("ENOTDIR", path);
      if ((await this.promises.readdir(at)).length) {
        throw fsError("ENOTEMPTY", path);
      }
      this.nodes.delete(at);
    },
    stat: async (path: string) => stats(this.get(path)),
    lstat: async (path: string) => stats(this.get(path)),
    // A clone without a checkout never makes links, but isomorphic-git
    // expects every file system to offer them.
    readlink: async (path: string): Promise<never> => {
      this.get(path);
      throw fsError("EINVAL", path);
    },
    symlink: async (target: string, path: string) =>
      this.promises.writeFile(path, target),
  };
}
