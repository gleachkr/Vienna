// What the person said about running each plugin, per repository: every
// plugin is asked about, Vienna's own included (notes/PLUGINS.md,
// "Lifecycle"). The answer holds for that plugin's code: a plugin whose
// plugin.json or worker changes is asked about again.

const KEY = "vienna:plugin-consent";

interface Answer {
  /** The plugin's code, hashed, when the person answered. */
  hash: string;
  allowed: boolean;
}

function read(): Record<string, Answer> {
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

/** Without storage, answers last as long as the page. */
let memory: Record<string, Answer> | null = null;

const keyOf = (repo: string, descriptor: string) => `${repo}\n${descriptor}`;

/** What was said about this code, or null if nothing has been. */
export function answerFor(
  repo: string,
  descriptor: string,
  hash: string,
): boolean | null {
  const answer = (memory ?? read())[keyOf(repo, descriptor)];
  return answer && answer.hash === hash ? answer.allowed : null;
}

export function recordAnswer(
  repo: string,
  descriptor: string,
  hash: string,
  allowed: boolean,
): void {
  const all = memory ?? read();
  all[keyOf(repo, descriptor)] = { hash, allowed };
  try {
    localStorage.setItem(KEY, JSON.stringify(all));
    memory = null;
  } catch {
    memory = all;
  }
}

/** The SHA-256 of a plugin's descriptor and code, as hex. */
export async function codeHash(
  descriptor: string,
  code: string,
): Promise<string> {
  const bytes = new TextEncoder().encode(`${descriptor}\0${code}`);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}
