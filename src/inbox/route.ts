// Pure routing from Herdr status events to worker signals for verification and inbox recording.
// Lead panes are ignored because waking the Lead emits its own events. Socket plus pane identifies
// workers because pane ids repeat across sessions.
import type { WorkspaceMapping } from "../herdr/state.ts";
import type { Task } from "../task/task.ts";
import type { WorkerSignal } from "../task/verify.ts";

/** A Herdr `pane.agent_status_changed` event plus the socket of the server that sent it. */
export type StatusEvent = {
  socket_path: string;
  pane_id: string;
  agent_status: string;
};

/** What to do with a status event. */
export type Route =
  | { action: "ignore"; reason: string }
  | { action: "record"; task: Task; signal: Exclude<WorkerSignal, "dead"> };

const SIGNALS: Record<string, Exclude<WorkerSignal, "dead">> = {
  idle: "settled",
  done: "settled",
  blocked: "blocked",
};

/** Maps a status event to a known worker signal or an ignore reason. */
export function routeEvent(
  event: StatusEvent,
  { mappings, tasks }: { mappings: WorkspaceMapping[]; tasks: Task[] },
): Route {
  const signal = SIGNALS[event.agent_status];
  if (!signal) {
    return { action: "ignore", reason: `status ${event.agent_status}` };
  }
  if (isLeadPane(event, mappings)) {
    return { action: "ignore", reason: "Lead pane" };
  }
  const task = latestOpenTaskForPane(event, tasks);
  return task
    ? { action: "record", task, signal }
    : { action: "ignore", reason: "unknown pane" };
}

function isLeadPane(
  event: StatusEvent,
  mappings: WorkspaceMapping[],
): boolean {
  return mappings.some((m) => samePane(event, m.socket_path, m.lead_pane_id));
}

function latestOpenTaskForPane(
  event: StatusEvent,
  tasks: Task[],
): Task | undefined {
  return tasks
    .filter((t) =>
      t.state !== "done" && t.worker !== null &&
      samePane(event, t.worker.socket_path, t.worker.pane_id)
    )
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))[0];
}

function samePane(event: StatusEvent, socket: string, pane: string): boolean {
  return event.socket_path === socket && event.pane_id === pane;
}
