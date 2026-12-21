// Handles Herdr plugin events: routes worker status changes and startup reconciliation, wakes the
// Lead, and logs outcomes or errors.
import { join } from "@std/path";
import type { Runner } from "../run.ts";
import type { Task } from "../task/task.ts";
import type { Outcome } from "../task/verify.ts";
import type { Route, StatusEvent } from "./worker.ts";
import type { WakeResult } from "./wake.ts";
import { herdr } from "../herdr/open.ts";
import { readProjects, stateDir } from "../project/config.ts";
import { listTasks } from "../task/task.ts";
import { outcomeForWorkerSignal } from "../task/verify.ts";
import { logHookEvent } from "./log.ts";
import { run } from "../run.ts";
import { routeEvent } from "./worker.ts";
import { wakeTask } from "./wake.ts";

/** Outcome of a hook step: a line for `hook.log`, or `ignored` for an event with nothing to report. */
type Entry = Record<string, unknown>;
type Env = { get(name: string): string | undefined };

/** Runs `sheepdog hook` from Herdr's plugin environment; returns an exit code. */
export async function hook(
  { env = Deno.env, run: runner = run }: { env?: Env; run?: Runner } = {},
): Promise<number> {
  const herdrBin = env.get("HERDR_BIN_PATH") || "herdr";
  const herdrRun: Runner = (cmd, args) => runner(cmd === "herdr" ? herdrBin : cmd, args);
  let entry: Entry;
  try {
    entry = await dispatch(env, herdrRun);
  } catch (e) {
    entry = {
      event: env.get("HERDR_PLUGIN_EVENT") || "unknown",
      error: e instanceof Error ? e.message : String(e),
    };
  }
  if (!("ignored" in entry)) {
    await logHookEvent(join(stateDir(), "hook.log"), entry);
  }
  return "error" in entry ? 1 : 0;
}

async function dispatch(env: Env, run: Runner): Promise<Entry> {
  const socket = required("HERDR_SOCKET_PATH", env);
  const event = env.get("HERDR_PLUGIN_EVENT") ?? "";
  if (event === "pane.agent_status_changed") {
    return await onStatusEvent(statusEvent(env, socket), run);
  }
  if (event === "startup") return await onStartup(socket, run);
  return { ignored: "not a hook event" };
}

function required(name: string, env: Env): string {
  const value = env.get(name);
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

function statusEvent(env: Env, socket: string): StatusEvent {
  const data = eventData(env.get("HERDR_PLUGIN_EVENT_JSON"));
  if (
    typeof data?.pane_id !== "string" || typeof data?.agent_status !== "string"
  ) {
    throw new Error(
      "Invalid Herdr event: missing data.pane_id or data.agent_status",
    );
  }
  return {
    socket_path: socket,
    pane_id: data.pane_id,
    agent_status: data.agent_status,
  };
}

function eventData(raw: string | undefined): Record<string, unknown> | null {
  try {
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed?.data && typeof parsed.data === "object" ? parsed.data : null;
  } catch {
    return null;
  }
}

async function onStatusEvent(event: StatusEvent, run: Runner): Promise<Entry> {
  const base = {
    event: "pane.agent_status_changed",
    socket_path: event.socket_path,
    pane_id: event.pane_id,
    agent_status: event.agent_status,
  };
  const route: Route = routeEvent(event, { tasks: await listTasks() });
  if (route.action === "ignore") return { ignored: route.reason };
  const task = route.task;
  const outcome = await outcomeForWorkerSignal(task.id, route.signal);
  if (!outcome) return { ignored: "no verdict in impl.md" };
  const wake = await wakeProjectLead(task, outcome, run);
  const entry = { ...base, task_id: task.id, outcome, wake };
  return wake.ok ? entry : { ...entry, error: wake.reason };
}

async function onStartup(socket: string, run: Runner): Promise<Entry> {
  const live = new Set(await livePanes(run));
  const vanished: Array<{ task_id: string; wake: WakeResult }> = [];
  for (const task of await listTasks()) {
    const worker = task.worker;
    if (task.state === "done" || worker?.socket_path !== socket) continue;
    if (live.has(worker.pane_id)) continue;
    vanished.push({
      task_id: task.id,
      wake: await wakeProjectLead(task, "blocked", run),
    });
  }
  const failed = vanished.filter((v) => !v.wake.ok);
  return failed.length
    ? {
      event: "startup",
      socket_path: socket,
      vanished,
      error: wakeReasons(failed),
    }
    : { ignored: "startup: no vanished workers" };
}

async function livePanes(run: Runner): Promise<string[]> {
  const listed = await herdr(run, ["agent", "list"]);
  const agents: Array<{ pane_id?: unknown }> = listed?.agents ?? [];
  return agents.map((a) => a.pane_id).filter((p) => typeof p === "string");
}

/** A missing Lead is a failed wake, never an error. */
async function wakeProjectLead(
  task: Task,
  outcome: Exclude<Outcome, null>,
  run: Runner,
): Promise<WakeResult> {
  const pane = await leadPane(task.project_id, run);
  if (!pane) return { ok: false, reason: "no Lead for the task's project" };
  return await wakeTask(task, { pane, outcome, run });
}

/** The failure reasons of the tasks whose wake did not go out, joined for one log line. */
function wakeReasons(entries: Array<{ wake: WakeResult }>): string {
  return entries.flatMap(({ wake }) => wake.ok ? [] : [wake.reason])
    .join("; ");
}

async function leadPane(projectId: string, run: Runner): Promise<string | null> {
  const listed = await herdr(run, ["workspace", "list"]);
  const workspaces: Array<{ workspace_id?: unknown; label?: unknown }> = listed?.workspaces ?? [];
  const project = (await readProjects()).find((p) => p.id === projectId);
  const workspace = workspaces.find((w) => w.label === project?.name);
  if (typeof workspace?.workspace_id !== "string") return null;
  const name = `lead-${workspace.workspace_id}`
    .toLowerCase().replace(/[^a-z0-9_-]/g, "-").slice(0, 32);
  const agent = await herdr(run, ["agent", "get", name]);
  const pane = agent?.agent?.pane_id;
  return typeof pane === "string" ? pane : null;
}
