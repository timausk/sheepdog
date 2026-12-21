// The Lead removes a done task's working files once its clean-up task has run, or the whole task
// directory when the issue is closed. `status.json`, the brief and the summary always stay.
import { join } from "@std/path";
import { stateDir } from "../project/config.ts";
import type { Task } from "./task.ts";
import { readTask, taskDir } from "./task.ts";

/** Files that only serve the working round; `status.json`, `brief.md`, `summary.md` and `review-<n>.md` stay. */
const TRANSIENT = /^(impl|impl-\d+|fix-\d+)\.md$|^(checks\.log|diff\.patch)$/;

/** Removes a `done` task's transient files, or with `closed` the whole task directory; returns the paths it removed. */
export async function cleanTask(
  taskId: string,
  { closed = false }: { closed?: boolean } = {},
): Promise<string[]> {
  const task = await readTask(taskId);
  refuseNotDone(task);
  return closed ? await removeTaskDir(task) : await removeTransient(task);
}

function refuseNotDone(task: Task): void {
  if (task.state !== "done") {
    throw new Error(`Cannot clean "${task.id}": it is ${task.state}, not done`);
  }
}

async function removeTaskDir(task: Task): Promise<string[]> {
  const dir = taskDir(task.id);
  const drafts = await listMatchingDrafts(
    await readOptional(join(dir, "brief.md")),
    join(stateDir(), "tasks"),
  );
  for (const path of drafts) await removeFile(path);
  await Deno.remove(dir, { recursive: true });
  return [...drafts, dir];
}

async function removeTransient(task: Task): Promise<string[]> {
  const dir = taskDir(task.id);
  const [summary, brief] = await Promise.all([
    readOptional(join(dir, "summary.md")),
    readOptional(join(dir, "brief.md")),
  ]);
  if (summary === null) {
    throw new Error(`Cannot clean "${dir}": no summary.md, write it first`);
  }
  const paths = [
    ...await listTransient(dir),
    ...await listMatchingDrafts(brief, join(stateDir(), "tasks")),
  ];
  for (const path of paths) await removeFile(path);
  return paths;
}

async function removeFile(path: string): Promise<void> {
  await Deno.remove(path).catch((e) => {
    if (!(e instanceof Deno.errors.NotFound)) throw e;
  });
}

async function readOptional(path: string): Promise<string | null> {
  return await Deno.readTextFile(path).catch((e) => {
    if (e instanceof Deno.errors.NotFound) return null;
    throw e;
  });
}

async function listTransient(dir: string): Promise<string[]> {
  const paths: string[] = [];
  for await (const entry of Deno.readDir(dir)) {
    if (entry.isFile && TRANSIENT.test(entry.name)) paths.push(join(dir, entry.name));
  }
  return paths;
}

/** The Lead's draft of a brief lives outside the task dir; it goes once it equals the task's `brief.md`. */
async function listMatchingDrafts(brief: string | null, tasksDir: string): Promise<string[]> {
  const paths: string[] = [];
  if (brief === null) return paths;
  try {
    for await (const entry of Deno.readDir(tasksDir)) {
      if (!entry.isFile || !entry.name.startsWith("draft-")) continue;
      const path = join(tasksDir, entry.name);
      if (await Deno.readTextFile(path) === brief) paths.push(path);
    }
  } catch (e) {
    if (!(e instanceof Deno.errors.NotFound)) throw e;
  }
  return paths;
}
