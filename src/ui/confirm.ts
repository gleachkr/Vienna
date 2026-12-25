// A question before something that can't be undone.

import { i18n } from "../i18n";
import { closeOnBackdrop } from "./dialog";

/** Ask; whether the person chose `action`, the button that does it. */
export function confirmed(
  question: string,
  action: string,
): Promise<boolean> {
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.className = "settings commit confirm";
    const body = document.createElement("div");
    body.className = "settings-body";
    const text = document.createElement("p");
    text.className = "description";
    text.id = "confirm-question";
    text.textContent = question;
    dialog.setAttribute("aria-labelledby", text.id);
    const button = (label: string, answer: boolean) => {
      const made = document.createElement("button");
      made.type = "button";
      made.textContent = label;
      made.addEventListener("click", () => settle(answer));
      return made;
    };
    const settle = (answer: boolean) => {
      dialog.remove();
      resolve(answer);
    };
    const act = button(action, true);
    act.className = "primary";
    const cancel = button(
      i18n.t("Cancel", {}, { comment: "Button: does nothing, and closes." }),
      false,
    );
    const actions = document.createElement("div");
    actions.className = "commit-actions";
    actions.append(act, cancel);
    body.append(text, actions);
    dialog.append(body);
    closeOnBackdrop(dialog, () => settle(false));
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      settle(false);
    });
    document.body.append(dialog);
    dialog.showModal();
    // The safe answer has the keyboard.
    cancel.focus();
  });
}
