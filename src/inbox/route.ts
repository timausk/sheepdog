// Pure routing from Herdr status events to worker signals. Socket plus pane identifies workers
// because pane ids repeat across Herdr sessions.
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

/** Maps a status event to the open task on that socket + pane, or an ignore reason. */
export function routeEvent(
  event: StatusEvent,
  { tasks }: { tasks: Task[] },
): Route {
  const signal = SIGNALS[event.agent_status];
  if (!signal) {
    return { action: "ignore", reason: `status ${event.agent_status}` };
  }
  const task = openTaskForPane(event, tasks);
  return task
    ? { action: "record", task, signal }
    : { action: "ignore", reason: "unknown pane" };
}

function openTaskForPane(
  event: StatusEvent,
  tasks: Task[],
): Task | undefined {
  return tasks
    .filter((t) =>
      t.state !== "done" && t.worker !== null &&
      t.worker.socket_path === event.socket_path &&
      t.worker.pane_id === event.pane_id
    )
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))[0];
}
