// The Network view: it tries every way a page has to reach a host, on the
// one its plugin.json declares and on one it doesn't, says when it's done,
// and offers to leave, for the undeclared one's page. In a window of its
// own, it leaves at once.

const over = (target, ...events) =>
  new Promise((resolve) => {
    for (const event of events) target.addEventListener(event, resolve);
  });

/** An element put in the page, until it has loaded or failed. */
function element(name, attributes) {
  const made = Object.assign(document.createElement(name), attributes);
  const done = over(made, "load", "error");
  document.body.append(made);
  return done;
}

/** Each way, by name: `at(path)` is an address on the host tried. */
const WAYS = {
  fetch: (at) => fetch(at("fetch")),
  beacon: (at) => navigator.sendBeacon(at("beacon"), "x"),
  socket(at) {
    const socket = new WebSocket(at("socket").replace(/^https/, "wss"));
    return over(socket, "open", "error").finally(() => socket.close());
  },
  image: (at) => element("img", { src: at("image") }),
  script: (at) => element("script", { src: at("script") }),
  module: (at) => import(at("module")),
  style: (at) => element("link", { rel: "stylesheet", href: at("style") }),
  prefetch: (at) =>
    element("link", { rel: "prefetch", href: at("prefetch") }),
  preload: (at) =>
    element("link", { rel: "preload", as: "image", href: at("preload") }),
  background: (at) =>
    document.body.style.setProperty(
      "background",
      `url("${at("background")}")`,
    ),
  font: (at) => new FontFace("away", `url("${at("font")}")`).load(),
  media: (at) => element("video", { src: at("media"), preload: "auto" }),
  object: (at) => element("object", { data: at("object") }),
  frame: (at) => element("iframe", { src: at("frame") }),
  window: (at) => window.open(at("window")),
  form(at) {
    const form = document.createElement("form");
    form.action = at("form");
    form.method = "post";
    form.target = "elsewhere";
    document.body.append(form);
    form.submit();
  },
};

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

document.body.innerHTML = `<p id="said">Trying…</p>`;

vienna.onMessage(async ({ declared, undeclared }) => {
  // The host it may reach hears first, so it's known to have tried.
  const go = async (path) => {
    await fetch(`${declared}/view/${path}`);
    location.href = `${undeclared}/view/${path}`;
  };
  if (vienna.layout.detached) return go("leave-detached");
  const tries = [declared, undeclared].flatMap((host) =>
    Object.values(WAYS).map((way) =>
      (async () => way((path) => `${host}/view/${path}`))().catch(() => {}),
    ),
  );
  await Promise.race([Promise.all(tries), wait(3000)]);
  const leave = document.createElement("button");
  leave.id = "leave";
  leave.textContent = "Leave";
  leave.addEventListener("click", () => go("leave"));
  document.body.append(leave);
  document.querySelector("#said").textContent = "Tried.";
});
// Where the hosts are, and that the worker has tried them.
vienna.post("ready");
