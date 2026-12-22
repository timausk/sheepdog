// The Lead starts a Reviewer once the checks are green: a fresh Reviewer tab per round reads the
// Coder's uncommitted diff against the brief and writes `review-<round>.md`.
import { join } from "@std/path";
import type { Project } from "../project/config.ts";
import type { Runner } from "../run.ts";
import type { Task } from "./task.ts";
import { callerLead, readTask, taskDir, transitionTask } from "./task.ts";
import { findStart, promptWorker, REVIEWER_AGENT, startWorker } from "../herdr/start.ts";

/** Starts a Reviewer on the task's diff and returns the task in `review`; refuses unless the checks passed or with no workspace. */
export async function startReview(taskId: string, project: Project, run: Runner): Promise<Task> {
  const task = await readTask(taskId);
  await refuseUnchecked(task);
  const start = await findStart(project, run);
  const dir = taskDir(task.id);
  const diff = await run("git", ["-C", project.id, "diff", "HEAD"]);
  if (diff.code !== 0) {
    throw new Error(
      `Cannot write ${dir}/diff.patch: git diff failed: ${(diff.stderr || diff.stdout).trim()}`,
    );
  }
  const fix = join(dir, `fix-${task.round}.md`);
  const hasFix = await Deno.stat(fix).then(() => true, () => false);
  await Deno.writeTextFile(join(dir, "diff.patch"), diff.stdout);

  const worker = await startWorker({ ...start, task }, "Reviewer", REVIEWER_AGENT);
  const moved = await transitionTask(task.id, {
    to: "review",
    worker: worker.assign,
    lead: callerLead(Deno.env),
  });
  if (!moved.ok) throw new Error(moved.reason);
  await promptWorker(
    run,
    worker.name,
    `Review the diff ${dir}/diff.patch against the brief ${dir}/brief.md` +
      (hasFix ? ` and the latest fix brief ${fix}` : "") +
      `; checks output is ${dir}/checks.log. ` +
      `Write your findings to ${dir}/review-${task.round}.md; its last line is exactly "verdict: approve" or "verdict: changes".`,
  );
  return moved.task;
}

async function refuseUnchecked(task: Task): Promise<void> {
  if (task.state !== "checks") {
    throw new Error(`Cannot review "${task.id}": it is ${task.state}, not checks`);
  }
  const log = await Deno.readTextFile(join(taskDir(task.id), "checks.log")).catch((e) => {
    if (e instanceof Deno.errors.NotFound) return null;
    throw e;
  });
  if (!log?.trimEnd().endsWith("exit: 0")) {
    throw new Error(`Cannot review "${task.id}": its checks.log does not end with exit: 0`);
  }
}
