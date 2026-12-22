// The Lead re-engages the task's own Coder instead of starting a new agent: failed checks, a
// Reviewer's "changes" or a blocked Coder all go to the next round on that same session.
import { join } from "@std/path";
import type { Runner } from "../run.ts";
import type { Task, Worker } from "./task.ts";
import { projectById } from "../project/config.ts";
import { callerLead, readTask, taskDir, transitionTask } from "./task.ts";
import { promptWorker, workerName } from "../herdr/start.ts";
import { findWorkspace, herdr } from "../herdr/open.ts";

/** Starts the next round on the task's Coder and returns the task in `coding`; refuses a wrong state or a missing, working or blocked Coder. */
export async function fixTask(taskId: string, brief: string, run: Runner): Promise<Task> {
  const task = await readTask(taskId);
  refuseNoFix(task);
  const socket = Deno.env.get("HERDR_SOCKET_PATH");
  if (!socket) {
    throw new Error("Cannot fix a task: HERDR_SOCKET_PATH is not set");
  }
  const name = await coderName(task, run);
  const worker = await coderPane(name, socket, run);
  const dir = taskDir(task.id);
  const next = task.round + 1;
  await renameImpl(dir, task.round);
  await Deno.writeTextFile(join(dir, `fix-${next}.md`), brief);
  const moved = await transitionTask(task.id, {
    to: "coding",
    worker,
    round: next,
    lead: callerLead(Deno.env),
  });
  if (!moved.ok) throw new Error(moved.reason);
  await promptWorker(
    run,
    name,
    `Read and execute ${dir}/fix-${next}.md. Write a new impl.md in ${dir}; its last line is exactly "verdict: done" or "verdict: blocked <reason>".`,
  );
  return moved.task;
}

function refuseNoFix(task: Task): void {
  if (!["checks", "review", "blocked"].includes(task.state)) {
    throw new Error(
      `Cannot fix "${task.id}": it is ${task.state}, not checks, review or blocked`,
    );
  }
}

async function coderName(task: Task, run: Runner): Promise<string> {
  const workspace = await findWorkspace(await projectById(task.project_id), run);
  if (!workspace) throw new Error(`Cannot fix "${task.id}": no Herdr workspace for its project`);
  return workerName("Coder", workspace, task);
}

async function coderPane(name: string, socket: string, run: Runner): Promise<Worker> {
  const agent = (await herdr(run, ["agent", "get", name]))?.agent;
  if (!agent) throw new Error(`Cannot fix a task: no Coder agent "${name}"`);
  if (!["idle", "done"].includes(agent.agent_status)) {
    throw new Error(`Cannot fix a task: Coder agent "${name}" is ${agent.agent_status}`);
  }
  return { socket_path: socket, pane_id: agent.pane_id };
}

/** A leftover impl.md would end the new round with the old verdict. */
async function renameImpl(dir: string, round: number): Promise<void> {
  await Deno.rename(join(dir, "impl.md"), join(dir, `impl-${round}.md`)).catch((e) => {
    if (!(e instanceof Deno.errors.NotFound)) throw e;
  });
}
