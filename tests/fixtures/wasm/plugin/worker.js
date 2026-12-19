// A test plugin: a language server that compiles the WebAssembly module
// its plugin.json pins (add.wasm, an i32 adder), and says what it adds up
// to. Plain JavaScript, served as it is from the fixture repository.
const send = (message) =>
  postMessage(JSON.stringify({ jsonrpc: "2.0", ...message }));
const say = (type, message) =>
  send({ method: "window/showMessage", params: { type, message } });

self.onmessage = async (event) => {
  const { id, method } = JSON.parse(event.data);
  if (method === "initialize") send({ id, result: { capabilities: {} } });
  else if (method === "initialized") {
    try {
      const bytes = await vienna.resource("add.wasm");
      const { instance } = await WebAssembly.instantiate(bytes);
      say(3, `2 + 3 = ${instance.exports.add(2, 3)}, by WebAssembly`);
    } catch (error) {
      say(1, `couldn't run add.wasm: ${error}`);
    }
  } else if (method === "shutdown") send({ id, result: null });
};
