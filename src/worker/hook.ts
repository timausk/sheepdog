// Entry point of the Herdr plugin: turns worker status changes and Herdr restarts into wakes.
import type { Runner } from "../run.ts";
import type { Wake } from "./wake.ts";
import { run } from "../run.ts";
import { log, wakeIfDue, wakeLead } from "./wake.ts";
import { isWorkerPane, listPanes, openWorkers } from "./worker.ts";

/** Runs `sheepdog hook` from Herdr's plugin environment; returns an exit code. */
export async function hook(runner: Runner = run): Promise<number> {
  const herdrBin = Deno.env.get("HERDR_BIN_PATH") || "herdr";
  const event = Deno.env.get("HERDR_PLUGIN_EVENT");
  try {
    const wakes = await dispatch(
      event,
      (cmd, args) => runner(cmd === "herdr" ? herdrBin : cmd, args),
    );
    return wakes.some((w) => w.error) ? 1 : 0;
  } catch (e) {
    await log({ event, error: e instanceof Error ? e.message : String(e) });
    return 1;
  }
}

async function dispatch(event: string | undefined, run: Runner): Promise<Wake[]> {
  if (event === "pane.agent_status_changed") return await onStatusChange(run);
  if (event === "startup") return await onStartup(run);
  return [];
}

async function onStatusChange(run: Runner): Promise<Wake[]> {
  const { pane_id, agent_status } = eventData();
  if (!["idle", "done", "blocked"].includes(agent_status)) return [];
  // The event may be stale by now, and a pane the user closed is gone: only the live status counts.
  const pane = (await listPanes(run)).find((p) => p.pane_id === pane_id);
  const worker = pane && (await openWorkers()).find((w) => isWorkerPane(w, pane));
  const wake = worker && await wakeIfDue({ worker, status: pane.agent_status }, run);
  return wake ? [wake] : [];
}

function eventData(): { pane_id: string; agent_status: string } {
  const data = JSON.parse(Deno.env.get("HERDR_PLUGIN_EVENT_JSON") || "{}").data;
  if (typeof data?.pane_id !== "string" || typeof data.agent_status !== "string") {
    throw new Error("Invalid Herdr event: missing data.pane_id or data.agent_status");
  }
  return data;
}

/** Statuses right after a restart are restored metadata, so only a missing pane counts. */
async function onStartup(run: Runner): Promise<Wake[]> {
  const socket = Deno.env.get("HERDR_SOCKET_PATH");
  if (!socket) throw new Error("HERDR_SOCKET_PATH is not set");
  const panes = await listPanes(run);
  const wakes: Wake[] = [];
  for (const worker of await openWorkers()) {
    if (worker.socket_path !== socket || panes.some((p) => isWorkerPane(worker, p))) continue;
    wakes.push(await wakeLead({ worker, outcome: "gone" }, run));
  }
  return wakes;
}
