import { join } from "@std/path";
import { readJsonc, writeJson } from "../json.ts";

/**
 * One Herdr workspace per project and Herdr server. Herdr plugins are global and pane ids repeat
 * across sessions, so events must be routed by `socket_path` plus pane/workspace id.
 */
export type WorkspaceMapping = {
  socket_path: string;
  workspace_id: string;
  lead_pane_id: string;
  project_id: string;
  /** OpenCode session of the Lead; resumed by `open` when the Lead process is gone. */
  lead_session_id: string | null;
};

/** Path of the workspace mapping file. */
export function workspacesFile(dataDir: string): string {
  return join(dataDir, "state", "workspaces.json");
}

/** All recorded project workspaces, across every Herdr session. Missing file = none. */
export async function readWorkspaces(
  dataDir: string,
): Promise<WorkspaceMapping[]> {
  try {
    return await readJsonc(workspacesFile(dataDir)) as WorkspaceMapping[];
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return [];
    throw e;
  }
}

/** Upserts the mapping for this project on this Herdr server. */
export async function saveWorkspace(
  dataDir: string,
  m: WorkspaceMapping,
): Promise<void> {
  const rest = (await readWorkspaces(dataDir)).filter((o) =>
    o.socket_path !== m.socket_path ||
    (o.project_id !== m.project_id && o.workspace_id !== m.workspace_id)
  );
  await writeJson(workspacesFile(dataDir), [...rest, m]);
}
