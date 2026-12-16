// What the dialogs share.

/**
 * Close a modal dialog on a click on its backdrop: one that started there
 * too, so a text selection dragged out of the dialog doesn't close it.
 */
export function closeOnBackdrop(
  dialog: HTMLDialogElement,
  close: () => void,
): void {
  let pressed = false;
  dialog.addEventListener("mousedown", (event) => {
    pressed = event.target === dialog;
  });
  dialog.addEventListener("click", (event) => {
    if (pressed && event.target === dialog) close();
    pressed = false;
  });
}
