// Decides when a worker's Lead is woken, posts the wake to the Lead's chat and logs it.
import { join } from "@std/path";
import type { Runner } from "../run.ts";
import type { Worker } from "./worker.ts";
import { writeJsonLine } from "../json.ts";
import { stateDir } from "../project/config.ts";
import { isWorkerPane, listPanes, openWorkers, saveWorker, workerDir } from "./worker.ts";

const OUTCOMES = {
  finished: "finished, read its report",
  blocked: "reported blocked, read its report",
  popup: "is waiting in a popup in its tab",
  stopped: "stopped without a verdict in its report",
  gone: "has no pane any more: its tab was closed or Herdr restarted",
};

/** Why the Lead is woken; part of the wake id. */
export type Outcome = keyof typeof OUTCOMES;

/** A wake that was posted, or that failed with `error`. */
export type Wake = { worker: string; round: number; outcome: Outcome; error?: string };

/** The verdict on the last non-empty line of `report.md`; null when there is none. */
export async function readVerdict(id: string): Promise<"finished" | "blocked" | null> {
  const text = await Deno.readTextFile(join(workerDir(id), "report.md")).catch((e) => {
    if (e instanceof Deno.errors.NotFound) return "";
    throw e;
  });
  const last = text.trimEnd().split("\n").at(-1)!.trim();
  if (/^verdict: (done|approve|changes)$/.test(last)) return "finished";
  return /^verdict: blocked(\s|$)/.test(last) ? "blocked" : null;
}

/** Wakes the Lead if the worker's Herdr status calls for it; without a pane only a verdict does. */
export async function wakeIfDue(
  { worker, status }: { worker: Worker; status: string | undefined },
  run: Runner,
): Promise<Wake | null> {
  const outcome = await dueOutcome(worker, status);
  return outcome && await wakeLead({ worker, outcome }, run);
}

/** Catches up on a status change the hook skipped because the round was not marked as prompted yet. */
export async function wakeIfMissed(worker: Worker, run: Runner): Promise<void> {
  try {
    const pane = (await listPanes(run)).find((p) => isWorkerPane(worker, p));
    if (pane) await wakeIfDue({ worker, status: pane.agent_status }, run);
  } catch (e) {
    await log({ worker: worker.id, error: e instanceof Error ? e.message : String(e) });
  }
}

/** Lists a project's open workers, hands them to `leadChat` if given and re-posts their pending wakes. */
export async function resumeWorkers(
  projectId: string,
  run: Runner,
  { leadChat }: { leadChat?: string | null } = {},
): Promise<{ workers: Worker[]; wakes: Wake[] }> {
  const panes = await listPanes(run);
  const workers = (await openWorkers()).filter((w) => w.project_id === projectId);
  // Saved before any wake is posted, so the records just read have no time to go stale.
  for (const worker of workers) {
    if (!leadChat || worker.lead_session_id === leadChat) continue;
    worker.lead_session_id = leadChat;
    await saveWorker(worker);
  }
  const wakes: Wake[] = [];
  for (const worker of workers) {
    const pane = panes.find((p) => isWorkerPane(worker, p));
    const wake = await wakeIfDue({ worker, status: pane?.agent_status }, run);
    if (wake) wakes.push(wake);
  }
  return { workers, wakes };
}

/** Posts one wake. OpenCode keeps only the first message per id, so each outcome wakes a chat once a round. */
export async function wakeLead(
  { worker, outcome }: { worker: Worker; outcome: Outcome },
  run: Runner,
): Promise<Wake> {
  const error = worker.lead_session_id
    ? await postWake(worker, outcome, run)
    : "no Lead chat saved: the worker was started outside OpenCode";
  const wake = { worker: worker.id, round: worker.round, outcome, ...(error ? { error } : {}) };
  await log(wake);
  return wake;
}

/** Appends one line to `hook.log`. */
export async function log(entry: Record<string, unknown>): Promise<void> {
  await writeJsonLine(join(stateDir(), "hook.log"), { at: new Date().toISOString(), ...entry });
}

async function dueOutcome(worker: Worker, status: string | undefined): Promise<Outcome | null> {
  if (!worker.prompted || status === "working") return null;
  if (status === "blocked") return "popup";
  const settled = status === "idle" || status === "done";
  return await readVerdict(worker.id) ?? (settled ? "stopped" : null);
}

/** Returns why the wake failed, or null. */
async function postWake(worker: Worker, outcome: Outcome, run: Runner): Promise<string | null> {
  const { id, round, lead_session_id } = worker;
  const r = await run("opencode", [
    "api",
    "post",
    `/api/session/${lead_session_id}/synthetic`,
    "--data",
    JSON.stringify({
      // The chat is part of the id: after open moves a worker, the same wake goes to the new chat,
      // and OpenCode would reject (409) an id the old chat already used.
      id: `msg_${id}_${lead_session_id}_r${round}_${outcome}`.replace(/[^A-Za-z0-9_]/g, "_"),
      text: `[sheepdog] ${worker.role} ${id} (round ${round}) ${OUTCOMES[outcome]}. ` +
        `Its folder is ${workerDir(id)}. Decide the next step.`,
      description: "sheepdog wake",
      delivery: "queue",
    }),
  ]);
  return r.code === 0
    ? null
    : `opencode api failed: ${(r.stderr || r.stdout).trim() || `exit ${r.code}`}`;
}
