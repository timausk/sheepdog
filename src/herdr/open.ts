// Opening a project's Herdr workspace and Lead. The workspace is found by its label (the project
// name) and the Lead session is resumed from OpenCode, so no mapping file is needed.
import type { Project } from "../project/config.ts";
import type { Runner } from "../run.ts";

// deno-lint-ignore no-explicit-any
type Json = any;

export const LEAD_AGENT = "sheepdog/lead";

/** Returns null for `*_not_found` and throws on any other Herdr error. */
export async function herdr(run: Runner, args: string[]): Promise<Json | null> {
  const r = await run("herdr", args);
  let out;
  try {
    out = JSON.parse(r.stdout.trim() || r.stderr); // errors arrive as JSON on stderr
  } catch {
    throw new Error(
      `Cannot parse output of "herdr ${args.join(" ")}": ${(r.stderr || r.stdout).trim()}`,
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

/** How `openLead()` left the Lead: running, resumed, or started fresh. */
export type OpenResult = {
  workspace_id: string;
  lead_pane_id: string;
  lead_session_id: string | null;
  lead: "running" | "resumed" | "started";
};

export async function openLead(project: Project, { run }: { run: Runner }): Promise<OpenResult> {
  const found = await findWorkspace(project, run);
  if (found) {
    const running = await runningLead(found, run);
    if (running) {
      return {
        workspace_id: found,
        lead_pane_id: running.pane_id,
        lead_session_id: running.session_id,
        lead: "running",
      };
    }
    const lead_pane_id = await ensureLeadPane(project, found, run);
    return await startLead(project, found, lead_pane_id, run);
  }
  const created = await createWorkspace(project, run);
  return await startLead(project, created.workspace_id, created.pane_id, run);
}

/** The workspace labelled with the project name, or null when none exists (`open` then creates one). */
export async function findWorkspace(project: Project, run: Runner): Promise<string | null> {
  const listed = await herdr(run, ["workspace", "list"]);
  const workspaces: Array<{ workspace_id?: unknown; label?: unknown }> =
    Array.isArray(listed?.workspaces) ? listed.workspaces : [];
  const match = workspaces.find((w) => w.label === project.name);
  return typeof match?.workspace_id === "string" ? match.workspace_id : null;
}

export function leadAgentName(workspace_id: string): string {
  return `lead-${workspace_id}`.toLowerCase().replace(/[^a-z0-9_-]/g, "-")
    .slice(0, 32);
}

async function runningLead(
  workspace_id: string,
  run: Runner,
): Promise<{ pane_id: string; session_id: string | null } | null> {
  const info = await herdr(run, ["agent", "get", leadAgentName(workspace_id)]);
  const agent = info?.agent;
  if (agent?.agent !== "opencode" || typeof agent.pane_id !== "string") {
    return null;
  }
  const session = agent.agent_session?.value;
  return {
    pane_id: agent.pane_id,
    session_id: typeof session === "string" ? session : null,
  };
}

async function ensureLeadPane(
  project: Project,
  workspace_id: string,
  run: Runner,
): Promise<string> {
  const existing = await leadPaneInWorkspace(workspace_id, run);
  if (existing) return existing;
  const r = await herdr(run, [
    "tab",
    "create",
    "--workspace",
    workspace_id,
    "--cwd",
    project.id,
    "--label",
    "Lead",
  ]);
  return r.root_pane.pane_id;
}

async function leadPaneInWorkspace(workspace_id: string, run: Runner): Promise<string | undefined> {
  const listed = await herdr(run, ["tab", "list", "--workspace", workspace_id]);
  const tabs: Array<{ tab_id?: unknown; label?: unknown }> = Array.isArray(listed?.tabs)
    ? listed.tabs
    : [];
  const leadTab = tabs.find((t) => t.label === "Lead");
  if (typeof leadTab?.tab_id !== "string") return undefined;
  const panes = await herdr(run, ["pane", "list", "--workspace", workspace_id]);
  const list: Array<{ pane_id?: unknown; tab_id?: unknown }> = Array.isArray(panes?.panes)
    ? panes.panes
    : [];
  const pane = list.find((p) => p.tab_id === leadTab.tab_id);
  return typeof pane?.pane_id === "string" ? pane.pane_id : undefined;
}

async function resumeOrStartLead(
  project: Project,
  run: Runner,
): Promise<{ id: string; lead: "resumed" | "started" }> {
  const existing = await findLeadSession(project, run);
  return existing ? { id: existing, lead: "resumed" } : {
    id: await createSession(project, LEAD_AGENT, project.models.lead, run),
    lead: "started",
  };
}

async function startLead(
  project: Project,
  workspace_id: string,
  lead_pane_id: string,
  run: Runner,
): Promise<OpenResult> {
  const session = await resumeOrStartLead(project, run);
  await startLeadAgent(workspace_id, lead_pane_id, session, project, run);
  return {
    workspace_id,
    lead_pane_id,
    lead_session_id: session.id,
    lead: session.lead,
  };
}

async function findLeadSession(project: Project, run: Runner): Promise<string | null> {
  const path = `/api/session?directory=${encodeURIComponent(project.id)}`;
  const listed = await run("opencode", ["api", "get", path]);
  if (listed.code !== 0) {
    throw new Error(
      `Cannot list OpenCode sessions: ${
        (listed.stderr || listed.stdout).trim() || `exit ${listed.code}`
      }`,
    );
  }
  const sessions = parseSessionList(listed.stdout);
  const session = sessions.find((s) => s.agent === LEAD_AGENT && !s.parentID);
  return session ? session.id : null;
}

function parseSessionList(
  stdout: string,
): Array<{ id: string; agent?: unknown; parentID?: unknown }> {
  try {
    const parsed = JSON.parse(stdout);
    if (Array.isArray(parsed?.data)) {
      return parsed.data.filter((s: { id?: unknown }) => typeof s?.id === "string");
    }
  } catch { /* Report the parse failure below. */ }
  throw new Error(`Cannot parse OpenCode session list: ${stdout.trim()}`);
}

/** Creates an OpenCode session for `agent` with `provider/model` in the project directory. */
export async function createSession(
  project: Project,
  agent: string,
  model: string,
  run: Runner,
): Promise<string> {
  const slash = model.indexOf("/");
  const created = await run("opencode", [
    "api",
    "post",
    "/api/session",
    "--data",
    JSON.stringify({
      title: `sheepdog ${agent.split("/")[1]} ${project.name}`,
      agent,
      model: {
        providerID: model.slice(0, slash),
        id: model.slice(slash + 1),
      },
      location: { directory: project.id },
    }),
  ]);
  let sid;
  try {
    sid = JSON.parse(created.stdout).data.id;
  } catch { /* Parse failures share the command-error report below. */ }
  if (created.code !== 0 || typeof sid !== "string") {
    throw new Error(
      `Cannot create OpenCode session: ${(created.stderr || created.stdout).trim()}`,
    );
  }
  return sid;
}

async function createWorkspace(
  project: Project,
  run: Runner,
): Promise<{ workspace_id: string; pane_id: string }> {
  const r = await herdr(run, ["workspace", "create", "--cwd", project.id, "--label", project.name]);
  await herdr(run, ["tab", "rename", r.tab.tab_id, "Lead"]);
  return {
    workspace_id: r.workspace.workspace_id,
    pane_id: r.root_pane.pane_id,
  };
}

async function startLeadAgent(
  workspace_id: string,
  pane: string,
  session: { id: string },
  project: Project,
  run: Runner,
): Promise<void> {
  await herdr(run, [
    "agent",
    "start",
    leadAgentName(workspace_id),
    "--kind",
    "opencode",
    "--pane",
    pane,
    "--",
    "--session",
    session.id,
    project.id,
  ]);
}
