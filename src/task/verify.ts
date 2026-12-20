// Verifies worker completion artefacts and converts Herdr worker signals into inbox outcomes.
// Blocked or dead workers always escalate; settled workers complete only after verification.
import { join } from "@std/path";
import type { Task } from "./task.ts";
import { taskDir } from "./task.ts";

/** Artefacts a worker must leave in the task directory; the marker goes into the first one. */
export const EXPECTED_ARTEFACTS = ["impl.md"];

/** What a worker pane reported: settled (`idle`/`done`), `blocked`, or gone (`dead`). */
export type WorkerSignal = "settled" | "blocked" | "dead";

/** What the signal means for the task; `null` = nothing to record yet. */
export type Outcome = "complete" | "blocked" | null;

/** Converts a worker signal into a verified task outcome. */
export async function outcomeForWorkerSignal(
  dataDir: string,
  { task, signal }: { task: Task; signal: WorkerSignal },
): Promise<Outcome> {
  if (signal !== "settled") return "blocked";
  return (await verifyCompletion(dataDir, task)).complete ? "complete" : null;
}

/** Result of `verifyCompletion()`, with the reason when incomplete. */
export type Verdict = { complete: true } | { complete: false; reason: string };

/** True only if every expected artefact exists and the first one contains the task's marker. */
export async function verifyCompletion(
  dataDir: string,
  task: Task,
): Promise<Verdict> {
  const dir = taskDir(dataDir, task.id);
  const texts: string[] = [];
  for (const name of EXPECTED_ARTEFACTS) {
    const text = await Deno.readTextFile(join(dir, name)).catch((e) => {
      if (e instanceof Deno.errors.NotFound) return null;
      throw e;
    });
    if (text === null) return { complete: false, reason: `missing ${name}` };
    texts.push(text);
  }
  return texts[0].includes(task.marker)
    ? { complete: true }
    : { complete: false, reason: `marker not in ${EXPECTED_ARTEFACTS[0]}` };
}
