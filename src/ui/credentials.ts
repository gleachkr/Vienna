// A git server's user name and password (or access token), asked for where
// it's needed: under the welcome page's error, and in the commit form.

import { saveCredentials } from "../forge/auth";
import { i18n } from "../i18n";

export function credentialsForm(
  host: string,
  saved: () => void,
): HTMLFormElement {
  const form = document.createElement("form");
  form.className = "credentials";
  const field = (
    label: string,
    name: string,
    type: string,
    autocomplete: AutoFill,
  ) => {
    const wrap = document.createElement("label");
    const text = document.createElement("span");
    text.textContent = label;
    const input = document.createElement("input");
    input.name = name;
    input.type = type;
    input.autocomplete = autocomplete;
    input.required = true;
    wrap.append(text, input);
    return wrap;
  };
  const note = document.createElement("p");
  note.textContent = i18n.t(
    "Kept in this browser, and sent only to {host}. An access token is better than your password, where the server has them.",
    { host },
  );
  const submit = document.createElement("button");
  submit.type = "submit";
  submit.textContent = i18n.t("Sign in to {host}", { host });
  form.append(
    field(i18n.t("User name"), "user", "text", "username"),
    field(
      i18n.t("Password or token"),
      "password",
      "password",
      "current-password",
    ),
    note,
    submit,
  );
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const data = new FormData(form);
    saveCredentials(
      host,
      String(data.get("user")),
      String(data.get("password")),
    );
    saved();
  });
  return form;
}
