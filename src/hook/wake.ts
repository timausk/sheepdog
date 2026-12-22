// Queues synthetic OpenCode wakes for a task's Lead chat.
import type { Runner } from "../run.ts";
import type { Task } from "../task/task.ts";
import type { Outcome } from "../task/verify.ts";
import { verdictFile } from "../task/verify.ts";

export type WakeResult =
  | { ok: true; session_id: string }
  | { ok: false; reason: string };

/** Wakes the Lead by the chat saved on the task; the session outlives OpenCode restarts, a pane does not. */
export async function wakeTask(
  task: Task,
  { session, outcome, run }: {
    session: string;
    outcome: Exclude<Outcome, null>;
    run: Runner;
  },
): Promise<WakeResult> {
  return await postWake({ task, outcome, sessionId: session, run });
}

async function postWake(
  { task, outcome, sessionId, run }: {
    task: Task;
    outcome: Exclude<Outcome, null>;
    sessionId: string;
    run: Runner;
  },
): Promise<WakeResult> {
  const r = await run("opencode", [
    "api",
    "post",
    `/api/session/${sessionId}/synthetic`,
    "--data",
    JSON.stringify({
      id: wakeId(task, outcome),
      text: wakeText(task, outcome),
      description: "sheepdog wake",
      delivery: "queue",
    }),
  ]);
  if (r.code !== 0) {
    return {
      ok: false,
      reason: `opencode api failed: ${(r.stderr || r.stdout).trim() || `exit ${r.code}`}`,
    };
  }
  return { ok: true, session_id: sessionId };
}

/** One message id per task, round, state and outcome: a repeated hook cannot open a second turn, and the Coder's and the Reviewer's wakes of one round differ. */
function wakeId(
  task: Pick<Task, "id" | "round" | "state">,
  outcome: Exclude<Outcome, null>,
): string {
  return `msg_${task.id}_r${task.round}_${task.state}_${outcome}`.replace(
    /[^A-Za-z0-9_]/g,
    "_",
  );
}

function wakeText(task: Task, outcome: Exclude<Outcome, null>): string {
  return `[sheepdog] task ${task.id} round ${task.round}: worker ${outcome}. ` +
    `Read its status.json and ${verdictFile(task)}, then decide the next step.`;
}
