// Re-posts pending Lead wakes when `open` runs.
import type { Project } from "../project/config.ts";
import type { Runner } from "../run.ts";
import type { Task } from "../task/task.ts";
import type { Outcome } from "../task/verify.ts";
import type { WakeResult } from "./wake.ts";
import { listTasks } from "../task/task.ts";
import { outcomeForWorkerSignal } from "../task/verify.ts";
import { wakeTask } from "./wake.ts";

export type ResumedTask = {
  task: Task;
  outcome: Exclude<Outcome, null>;
  wake: WakeResult;
};

export type Resume = { tasks: Task[]; wakes: ResumedTask[] };

/** Lists a project's open tasks and re-posts the wake of each one that already has a verdict; with no session, every pending wake is reported as failed. */
export async function resumeProject(
  project: Project,
  { session, run }: { session: string | null; run: Runner },
): Promise<Resume> {
  const tasks = (await listTasks()).filter((t) =>
    t.project_id === project.id && t.state !== "done"
  );
  const wakes: ResumedTask[] = [];
  for (const task of tasks) {
    const outcome = await outcomeForWorkerSignal(task, "settled");
    if (!outcome) continue;
    const wake = session
      ? await wakeTask(task, { session, outcome, run })
      : { ok: false as const, reason: "no Lead session id for the running Lead" };
    wakes.push({ task, outcome, wake });
  }
  return { tasks, wakes };
}
