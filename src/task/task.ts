// Persistent task lifecycle: one status.json per task under the XDG state dir, written by the
// Lead. Rejects illegal moves and reusing a worker pane across open tasks.
import { join } from "@std/path";
import { readJsonc, writeJson } from "../json.ts";
import { stateDir } from "../project/config.ts";

/** Lifecycle of a task; `blocked` can be entered from any state but `done`. */
export type TaskState =
  | "queued"
  | "coding"
  | "checks"
  | "review"
  | "done"
  | "blocked";

/** Legal next states. Failed checks and review blockers go back to `coding`. */
export const TRANSITIONS: Record<TaskState, TaskState[]> = {
  queued: ["coding", "blocked"],
  coding: ["checks", "blocked"],
  checks: ["review", "done", "coding", "blocked"],
  review: ["done", "coding", "blocked"],
  done: [],
  blocked: ["queued", "coding", "checks", "review"],
};

/** Herdr pane a worker runs in; pane ids repeat across Herdr sessions, so the socket is part of it. */
export type Worker = { socket_path: string; pane_id: string };

/** The chat the Lead ran the command from; it outlives OpenCode restarts and pane moves, unlike a pane. */
export type Lead = { session_id: string };

/** Current task state, stored in `tasks/<id>/status.json`. */
export type Task = {
  id: string;
  project_id: string;
  state: TaskState;
  /** Review round, starting at 1; the Lead bumps it for each fix round. */
  round: number;
  worker: Worker | null;
  worker_sessions?: string[];
  /** The Lead's chat; absent in tasks written before wakes went by session. */
  lead?: Lead;
  created_at: string;
  updated_at: string;
};

/** The chat that ran this command, from OpenCode's `OPENCODE_SESSION_ID`; null outside OpenCode. */
export function callerLead(env: { get(name: string): string | undefined }): Lead | null {
  const session_id = env.get("OPENCODE_SESSION_ID");
  return session_id ? { session_id } : null;
}

/** Result of `transitionTask()`: the updated task, or why the change was refused. */
export type TransitionResult =
  | { ok: true; task: Task }
  | { ok: false; reason: string; task: Task };

/** Directory holding a task's `status.json` and artefacts (`impl.md`, …). */
export function taskDir(id: string): string {
  return join(stateDir(), "tasks", id);
}

/** `T-YYYYMMDD-HHMM-<name>` in local time; name is lowercase letters, digits and dashes. */
export function taskId(name: string, now = new Date()): string {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) {
    throw new Error(
      `Invalid task name "${name}": use lowercase letters, digits and dashes`,
    );
  }
  const p = (n: number) => String(n).padStart(2, "0");
  const date = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}`;
  return `T-${date}-${p(now.getHours())}${p(now.getMinutes())}-${name}`;
}

/** Creates a `queued` task; refuses an id that already exists. */
export async function createTask(
  { name, project_id, now = new Date() }: {
    name: string;
    project_id: string;
    now?: Date;
  },
): Promise<Task> {
  const id = taskId(name, now);
  await claimTaskDir(id);
  const at = now.toISOString();
  const task: Task = {
    id,
    project_id,
    state: "queued",
    round: 1,
    worker: null,
    created_at: at,
    updated_at: at,
  };
  await writeJson(statusPath(id), task);
  return task;
}

/** Creates the task directory; failing if it exists makes the id claim atomic. */
async function claimTaskDir(id: string): Promise<void> {
  await Deno.mkdir(join(stateDir(), "tasks"), { recursive: true });
  try {
    await Deno.mkdir(taskDir(id));
  } catch (e) {
    if (e instanceof Deno.errors.AlreadyExists) {
      throw new Error(`Cannot create task "${id}": it already exists`);
    }
    throw e;
  }
}

function statusPath(id: string): string {
  return join(taskDir(id), "status.json");
}

/** Reads one task's state; throws NotFound if it does not exist. */
export async function readTask(id: string): Promise<Task> {
  try {
    return await readJsonc(statusPath(id)) as Task;
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) {
      throw new Deno.errors.NotFound(
        `Cannot read task "${id}": no status.json`,
      );
    }
    throw e;
  }
}

/** Every task with a status.json, sorted by id. No tasks = `[]`. */
export async function listTasks(): Promise<Task[]> {
  const tasks: Task[] = [];
  try {
    for await (const d of Deno.readDir(join(stateDir(), "tasks"))) {
      if (d.isDirectory) {
        const task = await readTask(d.name).catch(notFoundAsNull);
        if (task) tasks.push(task);
      }
    }
  } catch (e) {
    if (!(e instanceof Deno.errors.NotFound)) throw e;
  }
  return tasks.sort((a, b) => a.id.localeCompare(b.id));
}

function notFoundAsNull(e: unknown): null {
  if (e instanceof Deno.errors.NotFound) return null;
  throw e;
}

/** Applies a legal transition, refusing worker panes already assigned to another open task. */
export async function transitionTask(
  id: string,
  { to, worker, workerSession, round, lead, now = new Date() }: {
    to: TaskState;
    worker?: Worker;
    workerSession?: string;
    round?: number;
    /** Omitted or null keeps the saved chat, so a command run outside OpenCode never erases it. */
    lead?: Lead | null;
    now?: Date;
  },
): Promise<TransitionResult> {
  const task = await readTask(id);
  if (!TRANSITIONS[task.state].includes(to)) {
    return {
      ok: false,
      reason: `Illegal transition for "${task.id}": ${task.state} → ${to}`,
      task,
    };
  }
  if (worker) {
    const conflict = await workerConflict(task.id, worker);
    if (conflict) {
      return {
        ok: false,
        reason:
          `Cannot assign worker ${worker.pane_id} on ${worker.socket_path} to "${task.id}": already used by open task "${conflict.id}"`,
        task,
      };
    }
  }
  const next: Task = {
    ...task,
    state: to,
    round: round ?? task.round,
    updated_at: now.toISOString(),
    worker: worker ?? task.worker,
    worker_sessions: workerSession
      ? [...(task.worker_sessions ?? []), workerSession]
      : task.worker_sessions,
    lead: lead ?? task.lead,
  };
  await writeJson(statusPath(task.id), next);
  return { ok: true, task: next };
}

async function workerConflict(taskId: string, worker: Worker): Promise<Task | null> {
  const tasks = await listTasks();
  return tasks.find((t) =>
    t.id !== taskId && t.state !== "done" && t.worker !== null &&
    t.worker.socket_path === worker.socket_path &&
    t.worker.pane_id === worker.pane_id
  ) ?? null;
}
