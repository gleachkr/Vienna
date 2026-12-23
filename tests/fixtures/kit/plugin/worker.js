// A test plugin using each thing Vienna gives plugins that Vienna's own
// plugins don't (README.md). Plain JavaScript, served as it is from the
// fixture repository.
//
// `.kit` files: a line `def name` defines a name, `use name` uses one.

const send = (message) =>
  postMessage(JSON.stringify({ jsonrpc: "2.0", ...message }));

let nextId = 1;
const waiting = new Map();
/** A request to Vienna, answered by its result (or its error, thrown). */
function request(method, params) {
  const id = `kit-${nextId++}`;
  send({ id, method, params });
  return new Promise((resolve, reject) =>
    waiting.set(id, { resolve, reject }),
  );
}
const notify = (method, params) => send({ method, params });

/** The .kit files' text, by URI. */
const texts = new Map();

const lines = (uri) => (texts.get(uri) ?? "").split("\n");
const LINE = /^(def|use) +(\S+)/;

/** Where each name is defined: its file and line. */
function definitions() {
  const found = new Map();
  for (const uri of texts.keys())
    lines(uri).forEach((line, i) => {
      const m = LINE.exec(line);
      if (m?.[1] === "def") found.set(m[2], { uri, line: i });
    });
  return found;
}

const range = (line, from, to) => ({
  start: { line, character: from },
  end: { line, character: to },
});

/** The name at a position, and where it is on its line. */
function nameAt(uri, position) {
  const line = lines(uri)[position.line] ?? "";
  const m = LINE.exec(line);
  if (!m) return null;
  const from = m[0].length - m[2].length;
  if (position.character < from || position.character > m[0].length)
    return null;
  return { name: m[2], from, to: m[0].length };
}

function check() {
  const defs = definitions();
  for (const uri of texts.keys()) {
    const diagnostics = [];
    lines(uri).forEach((line, i) => {
      const m = LINE.exec(line);
      if (m?.[1] === "use" && !defs.has(m[2]))
        diagnostics.push({
          range: range(i, 4, 4 + m[2].length),
          severity: 1,
          message: `There's no def ${m[2]}.`,
        });
    });
    notify("textDocument/publishDiagnostics", { uri, diagnostics });
  }
}

const bytesOf = (base64) =>
  Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
const base64Of = (bytes) => btoa(String.fromCharCode(...bytes));
const errorOf = (error) =>
  error instanceof Error ? error.message : String(error);

let root = "";
/** The person's language, as Vienna said in `initialize`. */
let locale = "";
let viewOpen = false;
const toView = (message) =>
  viewOpen && notify("vienna/view/message", { view: "kit", message });

/** What the plugin's own worker said, once it's started. */
let inner = null;

/** Each thing Vienna gives, tried: what it gave, as said in the view. */
const PROBES = {
  async list() {
    const uris = await request("vienna/listFiles", null);
    return uris
      .filter((u) => u.startsWith(`${root}notes/`))
      .map((u) => u.slice(`${root}notes/`.length))
      .sort()
      .join(", ");
  },
  async read() {
    const got = await request("vienna/readFile", {
      uri: `${root}notes/pixel.png`,
    });
    const bytes = bytesOf(got.base64);
    const png = bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
    return `pixel.png: ${bytes.length} bytes${png ? ", a PNG" : ""}`;
  },
  async huge() {
    await request("vienna/readFile", { uri: `${root}notes/huge.bin` });
    return "huge.bin given";
  },
  async cache() {
    const kept = new Uint8Array(3000).fill(7);
    await request("vienna/cache/put", {
      key: "kit/probe-1",
      base64: base64Of(kept),
    });
    const back = await request("vienna/cache/get", { key: "kit/probe-1" });
    const bytes = back ? bytesOf(back.base64) : null;
    return bytes?.length === 3000 && bytes.every((b) => b === 7)
      ? "cache: 3000 bytes kept and given back"
      : "cache: not given back";
  },
  locale() {
    return `locale: ${locale}`;
  },
  async setting() {
    const [settings] = await request("workspace/configuration", {
      items: [{}],
    });
    return `greeting: ${settings?.greeting}`;
  },
  // Started once, however often the view opens: driven by a test, Firefox
  // now and then never returns from `new Worker` in a worker (it wakes the
  // new worker's thread, not the one waiting: WaitForIsDebuggerRegistered).
  worker() {
    inner ??= new Promise((resolve, reject) => {
      const url = URL.createObjectURL(
        new Blob(["onmessage = (e) => postMessage(e.data * 2);"], {
          type: "text/javascript",
        }),
      );
      const worker = new Worker(url);
      worker.onmessage = (e) =>
        resolve(`a worker of its own: 21 × 2 = ${e.data}`);
      worker.onerror = () =>
        reject(new Error("its own worker wouldn't start"));
      worker.postMessage(21);
    });
    return inner;
  },
};

/** Try each, telling the view as each answers (or fails, or hangs). */
function probe() {
  for (const [name, run] of Object.entries(PROBES)) {
    const hung = new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`${name}: no answer in 5 s`)), 5000),
    );
    Promise.race([run(), hung]).then(
      (text) => toView({ said: { [name]: text } }),
      (error) => toView({ said: { [name]: errorOf(error) } }),
    );
  }
}

/** Broken by "Break Kit": until it's run afresh. */
let broken = false;

async function answer(method, params) {
  const uri = params?.textDocument?.uri;
  switch (method) {
    case "initialize":
      root = params.rootUri ?? "";
      locale = params.locale ?? "";
      return {
        capabilities: {
          textDocumentSync: 1,
          completionProvider: {},
          definitionProvider: true,
          renameProvider: true,
          documentSymbolProvider: true,
          semanticTokensProvider: {
            legend: { tokenTypes: ["keyword"], tokenModifiers: [] },
            full: true,
          },
          executeCommandProvider: {
            commands: ["Export Kit notes", "Break Kit", "Crash Kit"],
          },
        },
      };
    case "shutdown":
      return null;
    case "textDocument/completion": {
      const line = lines(uri)[params.position.line] ?? "";
      if (!line.startsWith("use ")) return [];
      return [...definitions().keys()].map((label) => ({ label, kind: 3 }));
    }
    case "textDocument/hover": {
      if (broken) return { contents: "broken" };
      const at = nameAt(uri, params.position);
      const def = at && definitions().get(at.name);
      if (!def) return null;
      return {
        contents: {
          kind: "markdown",
          value: `**${at.name}**: defined in ${def.uri.slice(root.length)}, line ${def.line + 1}`,
        },
      };
    }
    case "textDocument/definition": {
      const at = nameAt(uri, params.position);
      const def = at && definitions().get(at.name);
      if (!def) return null;
      const length = at.name.length;
      return { uri: def.uri, range: range(def.line, 4, 4 + length) };
    }
    case "textDocument/rename": {
      const at = nameAt(uri, params.position);
      if (!at) return null;
      const changes = {};
      for (const file of texts.keys())
        lines(file).forEach((line, i) => {
          const m = LINE.exec(line);
          if (m?.[2] !== at.name) return;
          const from = m[0].length - m[2].length;
          if (!changes[file]) changes[file] = [];
          changes[file].push({
            range: range(i, from, m[0].length),
            newText: params.newName,
          });
        });
      return { changes };
    }
    case "textDocument/documentSymbol":
      return lines(uri).flatMap((line, i) => {
        const m = LINE.exec(line);
        if (m?.[1] !== "def") return [];
        const all = range(i, 0, line.length);
        return [{ name: m[2], kind: 12, range: all, selectionRange: all }];
      });
    case "textDocument/semanticTokens/full": {
      const data = [];
      let previous = 0;
      lines(uri).forEach((line, i) => {
        if (!LINE.test(line)) return;
        data.push(i - previous, 0, 3, 0, 0);
        previous = i;
      });
      return { data };
    }
    case "workspace/executeCommand": {
      // Broken, as a plugin whose WebAssembly crashed is: it says so, and
      // Vienna offers to restart it.
      if (params.command === "Break Kit") {
        broken = true;
        notify("vienna/failed", { message: "broken on purpose" });
        return null;
      }
      // Stopped: an error nothing catches.
      if (params.command === "Crash Kit") {
        setTimeout(() => {
          throw new Error("crashed on purpose");
        });
        return null;
      }
      // Slow, as compiling a document to export is: slower than the few
      // seconds Vienna gives a hover.
      // It says how it goes, and leaves the end to the answer.
      const progress = (value) =>
        notify("$/progress", { token: params.workDoneToken, value });
      progress({ kind: "begin", title: "Exporting notes…", percentage: 0 });
      await new Promise((resolve) => setTimeout(resolve, 1750));
      progress({ kind: "report", percentage: 50 });
      await new Promise((resolve) => setTimeout(resolve, 1750));
      const text = [...texts.keys()]
        .sort()
        .map((u) => texts.get(u))
        .join("\n");
      return request("vienna/saveFile", {
        name: "kit-notes.txt",
        base64: base64Of(new TextEncoder().encode(text)),
        type: "text/plain",
      }).then(() => null);
    }
    default:
      throw Object.assign(new Error(`Kit doesn't answer ${method}.`), {
        code: -32601,
      });
  }
}

self.onmessage = async (event) => {
  const { id, method, params, result, error } = JSON.parse(event.data);
  if (id !== undefined && method === undefined) {
    // An answer to one of ours.
    const waiter = waiting.get(id);
    waiting.delete(id);
    if (error) waiter?.reject(new Error(error.message));
    else waiter?.resolve(result);
    return;
  }
  if (id !== undefined) {
    try {
      send({ id, result: (await answer(method, params)) ?? null });
    } catch (e) {
      send({ id, error: { code: e.code ?? -32603, message: errorOf(e) } });
    }
    return;
  }
  switch (method) {
    case "initialized":
      // Hover, offered once it runs: LSP's dynamic registration.
      await request("client/registerCapability", {
        registrations: [
          {
            id: "kit-hover",
            method: "textDocument/hover",
            registerOptions: {},
          },
        ],
      });
      break;
    case "textDocument/didOpen":
      if (params.textDocument.uri.endsWith(".kit")) {
        texts.set(params.textDocument.uri, params.textDocument.text);
        check();
      }
      break;
    case "textDocument/didChange":
      if (texts.has(params.textDocument.uri)) {
        texts.set(params.textDocument.uri, params.contentChanges.at(-1).text);
        check();
      }
      break;
    case "vienna/view/didOpen":
      viewOpen = true;
      probe();
      break;
    case "vienna/view/didClose":
      viewOpen = false;
      break;
    case "vienna/view/message":
      // The view's link: the definition it names, shown in the editor.
      if (params.message?.go) {
        const def = definitions().get(params.message.go);
        if (def)
          await request("window/showDocument", {
            uri: def.uri,
            takeFocus: true,
            selection: range(def.line, 4, 4 + params.message.go.length),
          });
      }
      break;
    case "vienna/caret":
      toView({
        caret: `caret: ${params.textDocument.uri.slice(root.length)}, line ${params.position.line + 1}`,
      });
      break;
  }
};
