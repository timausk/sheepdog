/** One Coder per project: refuses a protected branch, uncommitted changes, an open task or a missing workspace. */
import { join } from "@std/path";
import type { Project } from "../project/config.ts";
import type { Runner } from "../run.ts";
import type { Task, Worker } from "../task/task.ts";
import { callerLead, createTask, listTasks, taskDir, transitionTask } from "../task/task.ts";
import { protectedBranchReason } from "./branch.ts";
import { createSession, findWorkspace, herdr } from "./open.ts";

export const CODER_AGENT = "sheepdog/coder";
export const REVIEWER_AGENT = "sheepdog/reviewer";

/** Starts a Coder on the brief and returns the task in `coding`; refuses a protected branch, uncommitted changes, an open task or a missing workspace before creating anything. */
export async function startTask(project: Project, briefFile: string, run: Runner): Promise<Task> {
  await refuseProtectedBranch(project, run);
  await refuseUncommittedChanges(project, run);
  await refuseOpenTask(project);
  const start = await findStart(project, run);
  const task = await createTask({ name: "coder", project_id: project.id });
  await Deno.rename(briefFile, join(taskDir(task.id), "brief.md"));
  return await startCoder({ ...start, task, run });
}

async function refuseProtectedBranch(project: Project, run: Runner): Promise<void> {
  const branch = await git(project.id, ["symbolic-ref", "--quiet", "--short", "HEAD"], run);
  const head = await git(
    project.id,
    ["symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD"],
    run,
  );
  const reason = protectedBranchReason(branch || null, head ? head.replace(/^origin\//, "") : null);
  if (reason) {
    throw new Error(
      `Cannot start a task for "${project.name}": ${reason} (switch to a feature branch)`,
    );
  }
}

/** Keeps two tasks out of one diff. */
async function refuseUncommittedChanges(project: Project, run: Runner): Promise<void> {
  const status = await run("git", ["-C", project.id, "status", "--porcelain"]);
  if (status.code !== 0) {
    throw new Error(
      `Cannot start a task for "${project.name}": git status failed (${status.stderr.trim()})`,
    );
  }
  if (status.stdout.trim()) {
    throw new Error(
      `Cannot start a task for "${project.name}": the checkout has uncommitted changes (commit or stash them first)`,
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

/** The Herdr socket and the project's workspace, read before a task exists so a refusal creates nothing. */
export type Start = { project: Project; socket: string; workspace: string; run: Runner };

export async function findStart(project: Project, run: Runner): Promise<Start> {
  const socket = Deno.env.get("HERDR_SOCKET_PATH");
  if (!socket) {
    throw new Error("Cannot start a worker: HERDR_SOCKET_PATH is not set");
  }
  const workspace = await findWorkspace(project, run);
  if (!workspace) {
    throw new Error(
      `No Herdr workspace for "${project.name}": run \`sheepdog open ${project.name}\` first`,
    );
  }
  return { project, socket, workspace, run };
}

async function startCoder(coder: Start & { task: Task }): Promise<Task> {
  const { task, run } = coder;
  const worker = await startWorker(coder, "Coder", CODER_AGENT);
  const moved = await transitionTask(task.id, {
    to: "coding",
    worker: worker.assign,
    workerSession: worker.session,
    lead: callerLead(Deno.env),
  });
  if (!moved.ok) throw new Error(moved.reason);
  const dir = taskDir(task.id);
  await promptWorker(
    run,
    worker.name,
    `Read and execute ${dir}/brief.md. Write impl.md in ${dir}; its last line is exactly "verdict: done" or "verdict: blocked <reason>".`,
  );
  return moved.task;
}

/** Creates a tab labelled `label` for a fresh agent; the caller moves the task onto it. */
export async function startWorker(
  { project, socket, workspace, task, run }: Start & { task: Task },
  label: string,
  agent: string,
): Promise<{ name: string; assign: Worker; session: string }> {
  const name = workerName(label, workspace, task);
  const tab = await herdr(run, [
    "tab",
    "create",
    "--workspace",
    workspace,
    "--cwd",
    project.id,
    "--label",
    label,
    "--no-focus",
  ]);
  const pane = tab.root_pane.pane_id;
  const model = agent === REVIEWER_AGENT ? project.models.reviewer : project.models.coder;
  const session = await createSession(project, agent, model, run);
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
  return { name, assign: { socket_path: socket, pane_id: pane }, session };
}

/** `<label>-<workspace>-<YYYYMMDD-HHMM>` (plus `-r<round>` for the Reviewer, who is fresh each round); the full timestamp keeps two tasks of the same hour apart. */
export function workerName(
  label: string,
  workspace: string,
  task: Pick<Task, "id" | "round">,
): string {
  const round = label === "Reviewer" ? `-r${task.round}` : "";
  return `${label}-${workspace}-${task.id.slice(2, 15)}${round}`
    .toLowerCase().replace(/[^a-z0-9_-]/g, "-");
}

/** Prompts the agent and returns once it is working or blocked, so the call does not wait for it. */
export async function promptWorker(run: Runner, name: string, text: string): Promise<void> {
  await herdr(
    run,
    ["agent", "prompt", name, text, "--wait", "--until", "working", "--until", "blocked"],
  );
}
