// The globals Vienna gives a plugin's scripts, as `vienna`. They differ
// between the worker and a panel or view, so they're types to declare,
// not globals declared for you:
//
//   import type { WorkerVienna } from "@aufbau/vienna-plugin";
//   declare const vienna: WorkerVienna;
//
//   import type { FrameVienna } from "@aufbau/vienna-plugin";
//   declare const vienna: FrameVienna<ToView, FromView>;

/**
 * In the worker. Its other channel is the worker's own: JSON-RPC strings,
 * as LSP sends them, by `postMessage` and `onmessage`, Vienna being the
 * client and the plugin a language server.
 */
export interface WorkerVienna {
  /** A resource plugin.json pins, by its URL there, as bytes. */
  resource(url: string): Promise<ArrayBuffer>;
  /** Every resource, by URL, in plugin.json's order. */
  resources(): Promise<ReadonlyMap<string, ArrayBuffer>>;
}

/** How a panel or view is placed. */
export interface Layout {
  /** Beside the editor, rather than in its place. */
  split: boolean;
  /**
   * In a window of its own, detached from Vienna's: the editor is in the
   * other, on screen too, as when `split`.
   */
  detached?: boolean;
}

/**
 * In a panel or view: messages to and from the worker, which sees them as
 * `vienna/panel/message` or `vienna/view/message`. `ToFrame` is what the
 * worker sends, `FromFrame` what the frame sends; both are JSON.
 */
export interface FrameVienna<ToFrame = unknown, FromFrame = unknown> {
  post(message: FromFrame): void;
  /** Messages sent before a listener is added wait for the first. */
  onMessage(listener: (message: ToFrame) => void): () => void;
  readonly layout: Layout;
  onLayout(listener: (layout: Layout) => void): () => void;
  /**
   * The person's language, as Vienna's (`en`, `de`; `en-XA`, its
   * pseudolocale): the frame's `<html lang>` too. The worker has it as
   * `initialize`'s `locale`.
   */
  readonly locale: string;
}
