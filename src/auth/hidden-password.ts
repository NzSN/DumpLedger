import { emitKeypressEvents } from "node:readline";

interface Keypress {
  readonly ctrl?: boolean;
  readonly meta?: boolean;
  readonly name?: string;
}

function restoreStdin(wasRaw: boolean | undefined): void {
  try {
    if (typeof process.stdin.setRawMode === "function" && process.stdin.isTTY === true) {
      process.stdin.setRawMode(wasRaw === true);
    }
  } catch {
    // Best-effort restore; callers still close other resources.
  }
  try {
    process.stdin.pause();
  } catch {
    // ignore
  }
}

function hiddenLine(prompt: string): Promise<string> {
  process.stderr.write(prompt);
  return new Promise((resolveLine, reject) => {
    let value = "";
    const finish = (result: { readonly value?: string; readonly error?: Error }): void => {
      process.stdin.removeListener("keypress", onKeypress);
      process.stderr.write("\n");
      if (result.error !== undefined) reject(result.error);
      else resolveLine(result.value ?? "");
    };
    const onKeypress = (text: string | undefined, key: Keypress): void => {
      if (key.ctrl === true && (key.name === "c" || key.name === "d")) {
        finish({ error: new Error("cancelled") });
      } else if (key.name === "return" || key.name === "enter") {
        finish({ value });
      } else if (key.name === "backspace") {
        value = Array.from(value).slice(0, -1).join("");
      } else if (text !== undefined && key.ctrl !== true && key.meta !== true && key.name !== "escape") {
        value += text;
      }
    };
    process.stdin.on("keypress", onKeypress);
  });
}

/**
 * Reads a password and confirmation from the controlling terminal without echo.
 * Restores raw-mode and pauses stdin on every completion and error path.
 */
export async function readConfirmedHiddenPassword(options: {
  readonly prompt: string;
  readonly confirmPrompt: string;
  readonly mismatchMessage: string;
}): Promise<string> {
  if (process.stdin.isTTY !== true || typeof process.stdin.setRawMode !== "function") {
    throw new Error("an interactive terminal is required");
  }
  emitKeypressEvents(process.stdin);
  const wasRaw = process.stdin.isRaw;
  process.stdin.setRawMode(true);
  process.stdin.resume();
  try {
    const password = await hiddenLine(options.prompt);
    const confirmation = await hiddenLine(options.confirmPrompt);
    if (password !== confirmation) throw new Error(options.mismatchMessage);
    return password;
  } finally {
    restoreStdin(wasRaw);
  }
}
