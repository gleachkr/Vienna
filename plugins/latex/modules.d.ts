// Modules the bundler makes, as the plugin imports them.

// pdf.js' worker, run on the view's own thread (view.ts): what it exports.
declare module "pdfjs-dist/build/pdf.worker.mjs" {
  export const WorkerMessageHandler: unknown;
}

// A script bundled as text, for a worker started from it (scripts/plugins.ts).
declare module "*?worker" {
  const source: string;
  export default source;
}
