// The Lead runs the project's checks once per Coder round: `coding` → `checks`, then one log file
// holding both streams and the exit code. The task stays in `checks`; the Lead decides the next move.
import { join } from "@std/path";
import type { Project } from "../project/config.ts";
import type { Runner } from "../run.ts";
import type { Task } from "./task.ts";
import { callerLead, readTask, taskDir, transitionTask } from "./task.ts";

/** What the checks wrote: the log path and whether the command exited 0. */
export type ChecksResult = { passed: boolean; code: number; log: string };

/** Runs the project's checks command in the project directory; refuses a task that is not `coding`. */
export async function checksTask(
  taskId: string,
  project: Project,
  run: Runner,
): Promise<ChecksResult> {
  const task = await readTask(taskId);
  if (task.state !== "coding") {
    throw new Error(`Cannot run checks for "${taskId}": it is ${task.state}, not coding`);
  }
  // An interrupted run must not leave the previous round's `exit: 0`.
  await Deno.writeTextFile(join(taskDir(task.id), "checks.log"), "");
  const moved = await transitionTask(task.id, { to: "checks", lead: callerLead(Deno.env) });
  if (!moved.ok) throw new Error(moved.reason);
  return await runChecks(moved.task, project, run);
}

async function runChecks(task: Task, project: Project, run: Runner): Promise<ChecksResult> {
  const result = await run("sh", ["-c", project.checks], { cwd: project.id });
  const log = join(taskDir(task.id), "checks.log");
  const stream = (t: string) => t && !t.endsWith("\n") ? `${t}\n` : t;
  const out = stream(result.stdout) + stream(result.stderr);
  await Deno.writeTextFile(log, `${out}exit: ${result.code}\n`);
  return { passed: result.code === 0, code: result.code, log };
}

/** Whether `checks.log` ends with `exit: 0`; a missing log counts as failed. */
export async function checksPassed(task: Task): Promise<boolean> {
  const log = await Deno.readTextFile(join(taskDir(task.id), "checks.log")).catch((e) => {
    if (e instanceof Deno.errors.NotFound) return "";
    throw e;
  });
  return log.trimEnd().endsWith("exit: 0");
}
