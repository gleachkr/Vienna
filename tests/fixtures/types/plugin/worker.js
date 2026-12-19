// A test plugin declaring a file type of its own, `.note`: a language
// server that marks each line starting TODO. Plain JavaScript, served as
// it is from the fixture repository.
const send = (message) =>
  postMessage(JSON.stringify({ jsonrpc: "2.0", ...message }));

function check(uri, text) {
  const diagnostics = text.split("\n").flatMap((line, i) =>
    line.startsWith("TODO")
      ? [
          {
            range: {
              start: { line: i, character: 0 },
              end: { line: i, character: line.length },
            },
            severity: 2,
            message: "Still to do",
          },
        ]
      : [],
  );
  send({
    method: "textDocument/publishDiagnostics",
    params: { uri, diagnostics },
  });
}

self.onmessage = (event) => {
  const { id, method, params } = JSON.parse(event.data);
  if (method === "initialize")
    send({ id, result: { capabilities: { textDocumentSync: 1 } } });
  else if (method === "textDocument/didOpen")
    check(params.textDocument.uri, params.textDocument.text);
  else if (method === "textDocument/didChange")
    check(params.textDocument.uri, params.contentChanges.at(-1).text);
  else if (method === "shutdown") send({ id, result: null });
};
