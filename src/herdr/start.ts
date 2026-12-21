/** One Coder per project: refuses a protected branch, an open task or a missing workspace. */
import { join } from "@std/path";
import type { Project } from "../project/config.ts";
import type { Runner } from "../run.ts";
import type { Task } from "../task/task.ts";
import { createTask, listTasks, taskDir, transitionTask } from "../task/task.ts";
import { protectedBranchReason } from "./branch.ts";
import { createSession, findWorkspace, herdr } from "./open.ts";

export const CODER_AGENT = "sheepdog/coder";

/** Starts a Coder on the brief and returns the task in `coding`; refuses a protected branch or an open task before creating anything. */
export async function startTask(project: Project, briefFile: string, run: Runner): Promise<Task> {
  const socket = Deno.env.get("HERDR_SOCKET_PATH");
  if (!socket) {
    throw new Error("Cannot start a task: HERDR_SOCKET_PATH is not set");
  }
  await refuseProtectedBranch(project, run);
  await refuseOpenTask(project);
  const workspace = await findWorkspace(project, run);
  if (!workspace) {
    throw new Error(
      `No Herdr workspace for "${project.name}": run \`sheepdog open ${project.name}\` first`,
    );
  }
  const task = await createTask({ name: "coder", project_id: project.id });
  await Deno.copyFile(briefFile, join(taskDir(task.id), "brief.md"));
  return await startCoder(project, workspace, socket, task, run);
}

async function refuseProtectedBranch(project: Project, run: Runner): Promise<void> {
  const branch = await git(project.id, ["symbolic-ref", "--quiet", "--short", "HEAD"], run);
  const head = await git(project.id, [
    "symbolic-ref",
    "--quiet",
    "--short",
    "refs/remotes/origin/HEAD",
  ], run);
  const reason = protectedBranchReason(branch || null, head ? head.replace(/^origin\//, "") : null);
  if (reason) {
    throw new Error(
      `Cannot start a task for "${project.name}": ${reason} (switch to a feature branch)`,
    );
  }
}

function git(cwd: string, args: string[], run: Runner): Promise<string> {
  return run("git", ["-C", cwd, ...args]).then((r) => r.stdout.trim());
}

async function refuseOpenTask(project: Project): Promise<void> {
  const open = (await listTasks()).find((t) => t.project_id === project.id && t.state !== "done");
  if (open) {
    throw new Error(
      `Cannot start a task for "${project.name}": ${open.id} is still open (${open.state})`,
    );
  }
}

async function startCoder(
  project: Project,
  workspace: string,
  socket: string,
  task: Task,
  run: Runner,
): Promise<Task> {
  const tab = await herdr(run, [
    "tab",
    "create",
    "--workspace",
    workspace,
    "--cwd",
    project.id,
    "--label",
    "Coder",
    "--no-focus",
  ]);
  const pane = tab.root_pane.pane_id;
  const moved = await transitionTask(task.id, {
    to: "coding",
    worker: { socket_path: socket, pane_id: pane },
  });
  if (!moved.ok) throw new Error(moved.reason);

  const name = `coder-${workspace}-${task.id.slice(2, 13)}`
    .toLowerCase().replace(/[^a-z0-9_-]/g, "-").slice(0, 32);
  const session = await createSession(project, CODER_AGENT, project.models.coder, run);
  await herdr(run, [
    "agent",
    "start",
    name,
    "--kind",
    "opencode",
    "--pane",
    pane,
    "--",
    "--session",
    session,
    project.id,
  ]);
  const dir = taskDir(task.id);
  await herdr(run, [
    "agent",
    "prompt",
    name,
    `Read and execute ${dir}/brief.md. Write impl.md in ${dir}; its last line is exactly "verdict: done" or "verdict: blocked <reason>".`,
    "--wait",
    "--until",
    "working",
    "--until",
    "blocked",
  ]);
  return moved.task;
}
