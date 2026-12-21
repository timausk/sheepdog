// Queues synthetic OpenCode wakes for a project's Lead.
import type { Runner } from "../run.ts";
import type { Task } from "../task/task.ts";
import type { Outcome } from "../task/verify.ts";
import { herdr, LEAD_AGENT } from "../herdr/open.ts";
import { verdictFile } from "../task/verify.ts";

export type WakeResult =
  | { ok: true; session_id: string }
  | { ok: false; reason: string };

/** Wakes the task's Lead, resolved from the live pane and else from its newest session. */
export async function wakeTask(
  task: Task,
  { pane, outcome, run }: {
    pane: string;
    outcome: Exclude<Outcome, null>;
    run: Runner;
  },
): Promise<WakeResult> {
  const sessionId = await leadSessionId(task.project_id, { pane, run });
  if (!sessionId) return { ok: false, reason: "no Lead session" };
  return await postWake({ task, outcome, sessionId, run });
}

async function leadSessionId(
  projectId: string,
  { pane, run }: { pane: string; run: Runner },
): Promise<string | null> {
  try {
    const agent = await herdr(run, ["agent", "get", pane]);
    const live = agent?.agent?.agent_session?.value;
    if (typeof live === "string" && live) return live;
  } catch { /* Fall back to the project's newest lead session. */ }
  const path = `/api/session?directory=${encodeURIComponent(projectId)}`;
  const listed = await run("opencode", ["api", "get", path]);
  if (listed.code !== 0) return null;
  const sessions = parseSessions(listed.stdout);
  const lead = sessions.find((s) => s.agent === LEAD_AGENT && !s.parentID);
  return lead?.id ?? null;
}

function parseSessions(
  stdout: string,
): Array<{ id: string; agent?: unknown; parentID?: unknown }> {
  try {
    const data = JSON.parse(stdout)?.data;
    if (Array.isArray(data)) {
      return data.filter((s) => typeof s?.id === "string");
    }
  } catch { /* Report the absence below. */ }
  return [];
}

async function postWake(
  { task, outcome, sessionId, run }: {
    task: Task;
    outcome: Exclude<Outcome, null>;
    sessionId: string;
    run: Runner;
  },
): Promise<WakeResult> {
  const r = await run("opencode", [
    "api",
    "post",
    `/api/session/${sessionId}/synthetic`,
    "--data",
    JSON.stringify({
      id: wakeId(task, outcome),
      text: wakeText(task, outcome),
      description: "sheepdog wake",
      delivery: "queue",
    }),
  ]);
  if (r.code !== 0) {
    return {
      ok: false,
      reason: `opencode api failed: ${(r.stderr || r.stdout).trim() || `exit ${r.code}`}`,
    };
  }
  return { ok: true, session_id: sessionId };
}

/** One message id per task, round, state and outcome: a repeated hook cannot open a second turn, and the Coder's and the Reviewer's wakes of one round differ. */
function wakeId(
  task: Pick<Task, "id" | "round" | "state">,
  outcome: Exclude<Outcome, null>,
): string {
  return `msg_${task.id}_r${task.round}_${task.state}_${outcome}`.replace(
    /[^A-Za-z0-9_]/g,
    "_",
  );
}

function wakeText(task: Task, outcome: Exclude<Outcome, null>): string {
  return `[sheepdog] task ${task.id} round ${task.round}: worker ${outcome}. ` +
    `Read its status.json and ${verdictFile(task)}, then decide the next step.`;
}
