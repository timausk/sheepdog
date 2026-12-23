// Cleans up after a task's Coder and Reviewers, going only by the session ids saved on the task.
import type { Runner } from "../run.ts";
import type { Task } from "./task.ts";
import { herdr } from "../herdr/open.ts";

/** Closes the tabs that run the task's saved sessions; returns a warning per failure instead of throwing. */
export async function closeWorkerTabs(
  { worker_sessions = [] }: Task,
  run: Runner,
): Promise<string[]> {
  if (worker_sessions.length === 0) return [];
  const warnings: string[] = [];
  const warn = (e: Error): undefined => {
    warnings.push(`Cannot close worker tab: ${e.message}`);
  };
  const tabs = await findTabs(worker_sessions, run).catch(warn) ?? [];
  for (const tab of tabs) await herdr(run, ["tab", "close", tab]).catch(warn);
  return warnings;
}

/** Permanently deletes the task's saved OpenCode sessions; returns a warning per failure, none for a session already gone. */
export async function deleteWorkerSessions(
  { worker_sessions = [] }: Task,
  run: Runner,
): Promise<string[]> {
  const warnings: string[] = [];
  for (const id of worker_sessions) {
    const { code, stdout, stderr } = await run("opencode", ["api", "delete", `/api/session/${id}`]);
    if (code === 0 || stdout.includes("SessionNotFoundError")) continue;
    warnings.push(`Cannot delete OpenCode session ${id}: ${(stderr || stdout).trim()}`);
  }
  return warnings;
}

async function findTabs(sessions: string[], run: Runner): Promise<string[]> {
  const listed = await herdr(run, ["pane", "list"]);
  const panes: Array<{ tab_id: string; agent_session?: { value: string } }> = listed?.panes ?? [];
  return panes.filter((p) => p.agent_session && sessions.includes(p.agent_session.value))
    .map((p) => p.tab_id);
}
