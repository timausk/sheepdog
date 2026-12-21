// Parses the verdict line that ends a worker's `impl.md` (Coder) or `review-<round>.md` (Reviewer)
// and converts Herdr worker signals into outcomes. Blocked or dead workers always escalate; settled
// workers complete only on a verdict that ends the file.
import { join } from "@std/path";
import type { Task } from "./task.ts";
import { taskDir } from "./task.ts";

/** What a worker pane reported: settled (`idle`/`done`), `blocked`, or gone (`dead`). */
export type WorkerSignal = "settled" | "blocked" | "dead";

/** What the signal means for the task; `null` = nothing to record yet. */
export type Outcome = "complete" | "blocked" | null;

/** Parsed verdict of the last non-empty line; a review `approve` and `changes` both count as done. */
export type Verdict =
  | { outcome: "done" }
  | { outcome: "blocked"; reason: string }
  | { outcome: null; reason: string };

/** Converts a worker signal into a verified task outcome; blocked or dead never completes. */
export async function outcomeForWorkerSignal(
  task: Pick<Task, "id" | "state" | "round">,
  signal: WorkerSignal,
): Promise<Outcome> {
  if (signal !== "settled") return "blocked";
  const verdict = await verifyCompletion(task);
  if (verdict.outcome === "done") return "complete";
  return verdict.outcome === "blocked" ? "blocked" : null;
}

/** The Reviewer writes `review-<round>.md`; every other round's worker writes `impl.md`. */
export function verdictFile(task: Pick<Task, "state" | "round">): string {
  return task.state === "review" ? `review-${task.round}.md` : "impl.md";
}

/** Reads the task's verdict file and parses its last line; a missing file reads as no verdict. */
export async function verifyCompletion(
  task: Pick<Task, "id" | "state" | "round">,
): Promise<Verdict> {
  const file = verdictFile(task);
  const text = await Deno.readTextFile(join(taskDir(task.id), file))
    .catch((e) => {
      if (e instanceof Deno.errors.NotFound) return null;
      throw e;
    });
  return parseVerdict(text, file);
}

/** Parses the last non-empty line as a verdict line; null text = the file `file` is missing. */
export function parseVerdict(text: string | null, file = "impl.md"): Verdict {
  if (text === null) return { outcome: null, reason: `missing ${file}` };
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const last = lines[lines.length - 1] ?? "";
  if (last === "verdict: done") return { outcome: "done" };
  if (last === "verdict: approve" || last === "verdict: changes") return { outcome: "done" };
  const blocked = last.match(/^verdict: blocked(?:\s+(.*))?$/);
  if (blocked) {
    return { outcome: "blocked", reason: blocked[1] || "no reason given" };
  }
  return {
    outcome: null,
    reason: `last line is not a verdict: "${last}"`,
  };
}
