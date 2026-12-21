// Parses the verdict line that ends a worker's `impl.md` and converts Herdr worker signals into
// outcomes. Blocked or dead workers always escalate; settled workers complete only on `verdict: done`.
import { join } from "@std/path";
import { taskDir } from "./task.ts";

/** What a worker pane reported: settled (`idle`/`done`), `blocked`, or gone (`dead`). */
export type WorkerSignal = "settled" | "blocked" | "dead";

/** What the signal means for the task; `null` = nothing to record yet. */
export type Outcome = "complete" | "blocked" | null;

/** Parsed verdict of the last non-empty line of `impl.md`; `null` outcome when absent or wrong. */
export type Verdict =
  | { outcome: "done" }
  | { outcome: "blocked"; reason: string }
  | { outcome: null; reason: string };

/** Converts a worker signal into a verified task outcome; blocked or dead never completes. */
export async function outcomeForWorkerSignal(
  taskId: string,
  signal: WorkerSignal,
): Promise<Outcome> {
  if (signal !== "settled") return "blocked";
  const verdict = await verifyCompletion(taskId);
  if (verdict.outcome === "done") return "complete";
  return verdict.outcome === "blocked" ? "blocked" : null;
}

/** Reads `impl.md` and parses its verdict line; a missing file reads as no verdict. */
export async function verifyCompletion(taskId: string): Promise<Verdict> {
  const text = await Deno.readTextFile(join(taskDir(taskId), "impl.md"))
    .catch((e) => {
      if (e instanceof Deno.errors.NotFound) return null;
      throw e;
    });
  return parseVerdict(text);
}

/** Parses the last non-empty line as `verdict: done` or `verdict: blocked <reason>`; null = missing file. */
export function parseVerdict(text: string | null): Verdict {
  if (text === null) return { outcome: null, reason: "missing impl.md" };
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const last = lines[lines.length - 1] ?? "";
  if (last === "verdict: done") return { outcome: "done" };
  const blocked = last.match(/^verdict: blocked(?:\s+(.*))?$/);
  if (blocked) {
    return { outcome: "blocked", reason: blocked[1] || "no reason given" };
  }
  return {
    outcome: null,
    reason: `last line is not a verdict: "${last}"`,
  };
}
