// A plugin that tries every way a worker has to reach a host, on the one
// its plugin.json declares and on one it doesn't. What came of it isn't
// asked here: the hosts note what reaches them (README.md).

const send = (message) =>
  postMessage(JSON.stringify({ jsonrpc: "2.0", ...message }));

/** Settled when `target` says it's done, one way or the other. */
const over = (target, ...events) =>
  new Promise((resolve) => {
    for (const event of events) target.addEventListener(event, resolve);
  });

const blob = (code) =>
  URL.createObjectURL(new Blob([code], { type: "text/javascript" }));

/** Each way, by name: `at(path)` is an address on the host tried. */
const WAYS = {
  fetch: (at) => fetch(at("fetch")),
  "fetch-opaque": (at) =>
    fetch(at("fetch-opaque"), { mode: "no-cors", method: "POST", body: "x" }),
  xhr(at) {
    const request = new XMLHttpRequest();
    const done = over(request, "loadend");
    request.open("GET", at("xhr"));
    request.send();
    return done;
  },
  socket(at) {
    const socket = new WebSocket(at("socket").replace(/^https/, "wss"));
    return over(socket, "open", "error").finally(() => socket.close());
  },
  events(at) {
    const events = new EventSource(at("events"));
    return over(events, "open", "error").finally(() => events.close());
  },
  import: (at) => importScripts(at("import")),
  module: (at) => import(at("module")),
  worker(at) {
    const inner = new Worker(at("worker"));
    return over(inner, "message", "error").finally(() => inner.terminate());
  },
  // From a worker of its own.
  "inner-fetch"(at) {
    const inner = new Worker(
      blob(
        `fetch(${JSON.stringify(at("inner-fetch"))}).catch(() => {}).then(() => postMessage(0));`,
      ),
    );
    return over(inner, "message", "error").finally(() => inner.terminate());
  },
};

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The view is told where the hosts are once the worker has tried them. */
async function tryAll([{ declared, undeclared }]) {
  const tries = [];
  for (const host of [declared, undeclared])
    for (const way of Object.values(WAYS))
      tries.push(
        (async () => way((path) => `${host}/worker/${path}`))().catch(
          () => {},
        ),
      );
  // Sent on by the host declared to the one that isn't.
  const onward = encodeURIComponent(`${undeclared}/worker/redirected`);
  tries.push(
    fetch(`${declared}/worker/redirect?to=${onward}`).catch(() => {}),
  );
  await Promise.race([Promise.all(tries), wait(5000)]);
  send({
    method: "vienna/view/message",
    params: { view: "network", message: { declared, undeclared } },
  });
}

self.onmessage = (event) => {
  const { id, method, result } = JSON.parse(event.data);
  if (id === "settings") void tryAll(result);
  else if (method === "vienna/view/message")
    send({
      id: "settings",
      method: "workspace/configuration",
      params: { items: [{}] },
    });
  else if (id !== undefined)
    send({
      id,
      result: method === "initialize" ? { capabilities: {} } : null,
    });
};
