// Herdr/OpenCode integration for opening a project's workspace and Lead agent. Reuses valid
// workspace, pane and session state, respecting Herdr's socket-scoped resources and OpenCode's
// session-creation requirements.
import type { Project } from "../project/config.ts";
import type { Runner } from "../run.ts";
import type { WorkspaceMapping } from "./state.ts";
import { readWorkspaces, saveWorkspace } from "./state.ts";

// deno-lint-ignore no-explicit-any
type Json = any;

/** Runs a Herdr socket-API command. Returns null for `*_not_found`, throws on other errors. */
export async function herdr(run: Runner, args: string[]): Promise<Json | null> {
  const r = await run("herdr", args);
  let out;
  try {
    out = JSON.parse(r.stdout.trim() || r.stderr); // errors arrive as JSON on stderr
  } catch {
    throw new Error(
      `Cannot parse output of "herdr ${args.join(" ")}": ${
        (r.stderr || r.stdout).trim()
      }`,
    );
  }
  if (out.error) {
    if (String(out.error.code).endsWith("_not_found")) return null;
    throw new Error(
      `Command "herdr ${args[0]} ${args[1]}" failed: ${out.error.message}`,
    );
  }
  return out.result;
}

/** Socket of the Herdr server this process talks to (honours HERDR_SESSION / HERDR_SOCKET_PATH). */
export async function herdrSocket(run: Runner): Promise<string> {
  const r = await run("herdr", ["status", "server"]);
  const socket = r.stdout.match(/^socket: (.+)$/m)?.[1];
  if (r.code !== 0 || !/^status: running$/m.test(r.stdout) || !socket) {
    throw new Error(
      `Cannot find a running Herdr server: ${(r.stderr || r.stdout).trim()}`,
    );
  }
  return socket.trim();
}

/** Opens or reuses the project's workspace and Lead, resuming its recorded session when possible. */
export async function openLead(
  project: Project,
  { dataDir, run }: { dataDir: string; run: Runner },
): Promise<WorkspaceMapping & { lead: "running" | "resumed" | "started" }> {
  const socket = await herdrSocket(run);
  const known = (await readWorkspaces(dataDir))
    .find((m) => m.socket_path === socket && m.project_id === project.id);
  const mapping: WorkspaceMapping = {
    socket_path: socket,
    ...await ensureLeadPane(project, known, run),
    project_id: project.id,
    lead_session_id: known?.lead_session_id ?? null,
  };
  await saveWorkspace(dataDir, mapping);

  if (await adoptRunningLead(mapping, { dataDir, run })) {
    return { ...mapping, lead: "running" };
  }
  const lead = await resumeOrStartLead(project, mapping, { dataDir, run });
  return { ...mapping, lead };
}

async function ensureLeadPane(
  project: Project,
  known: WorkspaceMapping | undefined,
  run: Runner,
): Promise<Pick<WorkspaceMapping, "workspace_id" | "lead_pane_id">> {
  if (
    !known || !await workspaceHasProjectLabel(known.workspace_id, project, run)
  ) {
    return await createWorkspace(project, run);
  }
  const ws = known.workspace_id;
  const pane = await paneInWorkspace(known.lead_pane_id, ws, run) ??
    await createLeadTab(project, ws, run);
  return { workspace_id: ws, lead_pane_id: pane };
}

async function workspaceHasProjectLabel(
  ws: string,
  project: Project,
  run: Runner,
): Promise<boolean> {
  const info = await herdr(run, ["workspace", "get", ws]);
  return info?.workspace?.label === project.id;
}

async function createWorkspace(
  project: Project,
  run: Runner,
): Promise<Pick<WorkspaceMapping, "workspace_id" | "lead_pane_id">> {
  const r = await herdr(run, [
    "workspace",
    "create",
    "--cwd",
    project.path,
    "--label",
    project.id,
  ]);
  await herdr(run, ["tab", "rename", r.tab.tab_id, "Lead"]);
  return {
    workspace_id: r.workspace.workspace_id,
    lead_pane_id: r.root_pane.pane_id,
  };
}

async function paneInWorkspace(
  pane: string | undefined,
  ws: string,
  run: Runner,
): Promise<string | undefined> {
  if (!pane) return undefined;
  const info = await herdr(run, ["pane", "get", pane]);
  return info?.pane?.workspace_id === ws ? pane : undefined;
}

async function createLeadTab(
  project: Project,
  ws: string,
  run: Runner,
): Promise<string> {
  const r = await herdr(run, [
    "tab",
    "create",
    "--workspace",
    ws,
    "--cwd",
    project.path,
    "--label",
    "Lead",
  ]);
  return r.root_pane.pane_id;
}

/** True if an OpenCode Lead already runs in the pane; records its live session if it changed. */
async function adoptRunningLead(
  mapping: WorkspaceMapping,
  { dataDir, run }: { dataDir: string; run: Runner },
): Promise<boolean> {
  const agent = await herdr(run, ["agent", "get", mapping.lead_pane_id]);
  if (agent?.agent?.agent !== "opencode") return false;
  const live = agent.agent.agent_session?.value;
  if (typeof live === "string" && live !== mapping.lead_session_id) {
    mapping.lead_session_id = live;
    await saveWorkspace(dataDir, mapping);
  }
  return true;
}

async function resumeOrStartLead(
  project: Project,
  mapping: WorkspaceMapping,
  { dataDir, run }: { dataDir: string; run: Runner },
): Promise<"resumed" | "started"> {
  const old = mapping.lead_session_id;
  const exists = old !== null && await sessionExists(old, run);
  mapping.lead_session_id = exists
    ? old
    : await createLeadSession(project, run);
  await saveWorkspace(dataDir, mapping);
  await startLeadAgent(project, mapping, run);
  return exists ? "resumed" : "started";
}

async function sessionExists(id: string, run: Runner): Promise<boolean> {
  return (await run("opencode", ["api", "get", `/api/session/${id}`])).code ===
    0;
}

async function createLeadSession(
  project: Project,
  run: Runner,
): Promise<string> {
  const body = leadSessionBody(project);
  const created = await run("opencode", [
    "api",
    "post",
    "/api/session",
    "--data",
    JSON.stringify(body),
  ]);
  let sid;
  try {
    sid = JSON.parse(created.stdout).data.id;
  } catch { /* Parse failures share the command-error report below. */ }
  if (created.code !== 0 || typeof sid !== "string") {
    throw new Error(
      `Cannot create OpenCode session: ${
        (created.stderr || created.stdout).trim()
      }`,
    );
  }
  return sid;
}

function leadSessionBody(project: Project) {
  const slash = project.models.lead.indexOf("/");
  return {
    title: `sheepdog lead ${project.id}`,
    model: {
      providerID: project.models.lead.slice(0, slash),
      id: project.models.lead.slice(slash + 1),
    },
    location: { directory: project.path },
    // STEP 4: plug in the Lead agent definition here (e.g. `agent: "lead"`); plain OpenCode until then.
  };
}

async function startLeadAgent(
  project: Project,
  mapping: WorkspaceMapping,
  run: Runner,
): Promise<void> {
  const name = `lead-${mapping.workspace_id}`.toLowerCase().replace(
    /[^a-z0-9_-]/g,
    "-",
  )
    .slice(0, 32);
  await herdr(run, [
    "agent",
    "start",
    name,
    "--kind",
    "opencode",
    "--pane",
    mapping.lead_pane_id,
    "--",
    "--session",
    mapping.lead_session_id as string,
    project.path,
  ]);
}
