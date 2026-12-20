// Persistent task lifecycle and transition state machine. Transition snapshots and sequence
// numbers let the worker-event consumer reject stale events and resolve concurrent updates
// without Herdr/OpenCode calls.
import { join } from "@std/path";
import { createJson, readJsonc, writeJson } from "../json.ts";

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
  checks: ["review", "coding", "blocked"],
  review: ["done", "coding", "blocked"],
  done: [],
  blocked: ["queued", "coding", "checks", "review"],
};

/** Herdr pane a worker runs in; pane ids repeat across Herdr sessions, so the socket is part of it. */
export type Worker = { socket_path: string; pane_id: string };

/** A state change; `seq` counts transitions, so events from an older phase can be told apart. */
export type Transition = {
  seq: number;
  from: TaskState | null;
  to: TaskState;
  at: string;
};

/** Current task state, copied from its latest transition snapshot. */
export type Task = {
  id: string;
  project_id: string;
  state: TaskState;
  /** Unique completion marker the worker must write into `impl.md`. */
  marker: string;
  created_at: string;
  updated_at: string;
  last_transition: Transition;
  worker: Worker | null;
};

/** Result of `transitionTask()`: the updated task, or why the change was refused. */
export type TransitionResult =
  | { ok: true; task: Task }
  | { ok: false; reason: string; task: Task };

/** Directory holding a task's status and artefacts. */
export function taskDir(dataDir: string, id: string): string {
  return join(dataDir, "tasks", id);
}

/** `T-YYYYMMDD-HHMM-<name>` in local time; name is lowercase letters, digits and dashes. */
export function taskId(name: string, now = new Date()): string {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) {
    throw new Error(
      `Invalid task name "${name}": use lowercase letters, digits and dashes`,
    );
  }
  const p = (n: number) => String(n).padStart(2, "0");
  const date = `${now.getFullYear()}${p(now.getMonth() + 1)}${
    p(now.getDate())
  }`;
  return `T-${date}-${p(now.getHours())}${p(now.getMinutes())}-${name}`;
}

/** Creates a `queued` task with a fresh marker; refuses an id that already exists. */
export async function createTask(
  dataDir: string,
  { name, project_id, now = new Date() }: {
    name: string;
    project_id: string;
    now?: Date;
  },
): Promise<Task> {
  const id = taskId(name, now);
  await claimTaskDir(dataDir, id);
  const at = now.toISOString();
  const task: Task = {
    id,
    project_id,
    state: "queued",
    marker: `DONE ${id} ${crypto.randomUUID().slice(0, 8)}`,
    created_at: at,
    updated_at: at,
    last_transition: { seq: 0, from: null, to: "queued", at },
    worker: null,
  };
  await createJson(snapshotPath(dataDir, task), task);
  await syncStatus(dataDir, id);
  return task;
}

/** Creates the task directory; failing if it exists makes the id claim atomic. */
async function claimTaskDir(dataDir: string, id: string): Promise<void> {
  await Deno.mkdir(join(dataDir, "tasks"), { recursive: true });
  try {
    await Deno.mkdir(taskDir(dataDir, id));
  } catch (e) {
    if (e instanceof Deno.errors.AlreadyExists) {
      throw new Error(`Cannot create task "${id}": it already exists`);
    }
    throw e;
  }
}

function snapshotPath(dataDir: string, task: Task): string {
  const seq = String(task.last_transition.seq).padStart(6, "0");
  return join(taskDir(dataDir, task.id), "transitions", `${seq}.json`);
}

/**
 * Copies the latest snapshot to `status.json`, repeating until no newer snapshot appeared
 * meanwhile, so a slow writer cannot leave an older state there.
 */
async function syncStatus(dataDir: string, id: string): Promise<void> {
  for (;;) {
    const latest = await readTask(dataDir, id);
    await writeJson(join(taskDir(dataDir, id), "status.json"), latest);
    const again = await readTask(dataDir, id);
    if (again.last_transition.seq === latest.last_transition.seq) return;
  }
}

/** Reads one task's current state (its latest snapshot); throws NotFound if it does not exist. */
export async function readTask(dataDir: string, id: string): Promise<Task> {
  const dir = join(taskDir(dataDir, id), "transitions");
  let latest = "";
  for await (const f of Deno.readDir(dir)) {
    if (f.isFile && /^\d+\.json$/.test(f.name) && f.name > latest) {
      latest = f.name;
    }
  }
  if (!latest) {
    throw new Deno.errors.NotFound(`Cannot read task "${id}": no snapshot`);
  }
  return await readJsonc(join(dir, latest)) as Task;
}

/** Every task with at least one snapshot, sorted by id. No tasks = `[]`. */
export async function listTasks(dataDir: string): Promise<Task[]> {
  const tasks: Task[] = [];
  try {
    for await (const d of Deno.readDir(join(dataDir, "tasks"))) {
      if (d.isDirectory) {
        const task = await readTask(dataDir, d.name).catch(notFoundAsNull);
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

/** Applies a legal transition, refusing stale `seq` guards and concurrent claims on the next seq. */
export async function transitionTask(
  dataDir: string,
  { id, to, seq, worker, now = new Date() }: {
    id: string;
    to: TaskState;
    seq?: number;
    worker?: Worker;
    now?: Date;
  },
): Promise<TransitionResult> {
  const task = await readTask(dataDir, id);
  const refused = refusal(task, to, seq);
  if (refused) return { ok: false, reason: refused, task };
  const at = now.toISOString();
  const next: Task = {
    ...task,
    state: to,
    updated_at: at,
    last_transition: {
      seq: task.last_transition.seq + 1,
      from: task.state,
      to,
      at,
    },
    worker: worker ?? task.worker,
  };
  if (!await createJson(snapshotPath(dataDir, next), next)) {
    return {
      ok: false,
      reason:
        `Concurrent transition for "${id}": seq ${next.last_transition.seq} is taken`,
      task: await readTask(dataDir, id),
    };
  }
  await syncStatus(dataDir, id);
  return { ok: true, task: next };
}

function refusal(task: Task, to: TaskState, seq?: number): string | null {
  if (seq !== undefined && seq !== task.last_transition.seq) {
    return `Stale transition for "${task.id}": expected seq ${seq}, task is at ${task.last_transition.seq}`;
  }
  if (!TRANSITIONS[task.state].includes(to)) {
    return `Illegal transition for "${task.id}": ${task.state} → ${to}`;
  }
  return null;
}
