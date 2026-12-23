// One folder per worker under `tasks/` in the state dir; `worker.json` is its record. Folders without
// one (tasks of older versions, drafts) are not workers and are left alone.
import { join } from "@std/path";
import type { Role } from "../project/config.ts";
import type { Runner } from "../run.ts";
import { stateDir } from "../project/config.ts";
import { herdr } from "../herdr/open.ts";
import { readJsonc, writeJson } from "../json.ts";

/** The Lead is no worker: `sheepdog open` starts it, and it has no record. */
export type WorkerRole = Exclude<Role, "lead">;

/** The content of `worker.json`. */
export type Worker = {
  id: string;
  project_id: string;
  role: WorkerRole;
  /** Pane ids are unique only within one Herdr server. */
  socket_path: string;
  pane_id: string;
  session_id: string;
  /** Null when started outside OpenCode. */
  lead_session_id: string | null;
  round: number;
  fix_rounds: number;
  /** No wake goes out until Herdr has seen the worker act on this round's prompt. */
  prompted: boolean;
  closed: boolean;
};

/** A pane as `herdr agent list` and `herdr pane list` report it. */
export type Pane = {
  pane_id: string;
  tab_id: string;
  agent_status: string;
  agent_session?: { value: string } | null;
};

/** Only builds the path; the folder may not exist. */
export function workerDir(id: string): string {
  return join(stateDir(), "tasks", id);
}

/** Creates the folder of a new worker and returns its id; `mkdir` makes the claim atomic. */
export async function claimWorkerDir(role: WorkerRole, now = new Date()): Promise<string> {
  const p = (n: number) => String(n).padStart(2, "0");
  const date = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}`;
  const time = `${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
  const id = `T-${date}-${time}-${role}`;
  await Deno.mkdir(join(stateDir(), "tasks"), { recursive: true });
  await Deno.mkdir(workerDir(id)).catch((e) => {
    if (!(e instanceof Deno.errors.AlreadyExists)) throw e;
    throw new Error(`Cannot create worker "${id}": it already exists, try again`);
  });
  return id;
}

/** Replaces the whole record; the last writer wins. */
export async function saveWorker(worker: Worker): Promise<void> {
  await writeJson(recordPath(worker.id), worker);
}

/** Throws when there is no worker with this id. */
export async function readWorker(id: string): Promise<Worker> {
  const worker = await readRecord(id);
  if (!worker) throw new Error(`Unknown worker "${id}"`);
  return worker;
}

/** Every worker not closed yet, oldest first. */
export async function openWorkers(): Promise<Worker[]> {
  const workers: Worker[] = [];
  try {
    for await (const entry of Deno.readDir(join(stateDir(), "tasks"))) {
      const worker = entry.isDirectory ? await readRecord(entry.name) : null;
      if (worker && !worker.closed) workers.push(worker);
    }
  } catch (e) {
    if (!(e instanceof Deno.errors.NotFound)) throw e;
  }
  return workers.sort((a, b) => a.id.localeCompare(b.id));
}

/** Herdr's live agents, or with `pane` every pane, including those whose agent has quit. */
export async function listPanes(run: Runner, kind: "agent" | "pane" = "agent"): Promise<Pane[]> {
  return (await herdr(run, [kind, "list"]))?.[`${kind}s`] ?? [];
}

/** Matches by session, as a moved pane gets a new id; by pane id only when Herdr reports no session. */
export function isWorkerPane(worker: Worker, pane: Pane): boolean {
  if (pane.agent_session) return pane.agent_session.value === worker.session_id;
  return pane.pane_id === worker.pane_id &&
    worker.socket_path === Deno.env.get("HERDR_SOCKET_PATH");
}

function recordPath(id: string): string {
  return join(workerDir(id), "worker.json");
}

async function readRecord(id: string): Promise<Worker | null> {
  try {
    return await readJsonc(recordPath(id)) as Worker;
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return null;
    throw e;
  }
}
