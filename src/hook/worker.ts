// Routes Herdr worker status events to the newest open task on the same socket and pane.
import type { Task } from "../task/task.ts";
import type { WorkerSignal } from "../task/verify.ts";

export type StatusEvent = {
  socket_path: string;
  pane_id: string;
  agent_status: string;
};

export type Route =
  | { action: "ignore"; reason: string }
  | { action: "wake"; task: Task; signal: WorkerSignal };

const SIGNALS: Record<string, WorkerSignal> = {
  idle: "settled",
  done: "settled",
  blocked: "blocked",
};

/** Maps a Herdr status to the newest open task on that socket + pane; unknown statuses are ignored. */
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
    ? { action: "wake", task, signal }
    : { action: "ignore", reason: "no open task on this pane" };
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
