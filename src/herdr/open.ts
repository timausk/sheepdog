// Opening a project's Herdr workspace and Lead. The workspace is found by its label (the project
// name) and the Lead session is resumed from OpenCode, so no mapping file is needed.
import type { Project } from "../project/config.ts";
import type { Runner } from "../run.ts";

// deno-lint-ignore no-explicit-any
type Json = any;

const LEAD_AGENT = "sheepdog/lead";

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

/** How `openLead()` left the Lead; with `here`, its chat still has to be shown with `runLeadHere()`. */
export type OpenResult = {
  workspace_id: string;
  lead_pane_id: string;
  lead_session_id: string;
  lead: "running" | "resumed" | "started";
  here: boolean;
};

/** Finds or starts the Lead in the project's Lead tab; throws when something else occupies the tab. */
export async function openLead(project: Project, { run }: { run: Runner }): Promise<OpenResult> {
  const workspace_id = await findWorkspace(project, run);
  if (!workspace_id) {
    const created = await createWorkspace(project, run);
    return await startLead(project, created.workspace_id, created.pane_id, run);
  }
  const panes = await leadPanes(workspace_id, run);
  const own = await ownPane(panes, run);
  if (own) {
    const session = await resumeOrStartLead(project, run);
    return openResult(workspace_id, own.pane_id, session, true);
  }
  const running = panes.find((p) => p.agent === "opencode");
  if (running) {
    const id = await shownLeadChat(project, running, run);
    return openResult(workspace_id, running.pane_id, { id, lead: "running" });
  }
  if (panes[0]) await refuseBusyPane(project, panes[0], run);
  const lead_pane_id = panes[0]?.pane_id ?? await createLeadTab(project, workspace_id, run);
  return await startLead(project, workspace_id, lead_pane_id, run);
}

/** Shows the Lead chat in this terminal; returns OpenCode's exit code once the user quits it. */
export async function runLeadHere(project: Project, opened: OpenResult): Promise<number> {
  const child = new Deno.Command("opencode", {
    args: ["--session", opened.lead_session_id, project.id],
    // OpenCode reports its chat to Herdr under this id, and a moved pane's shell has an outdated one.
    env: { HERDR_PANE_ID: opened.lead_pane_id },
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  }).spawn();
  return (await child.status).code;
}

/** The workspace labelled with the project name, or null when none exists (`open` then creates one). */
export async function findWorkspace(project: Project, run: Runner): Promise<string | null> {
  const listed = await herdr(run, ["workspace", "list"]);
  const workspaces: Array<{ workspace_id?: unknown; label?: unknown }> =
    Array.isArray(listed?.workspaces) ? listed.workspaces : [];
  const match = workspaces.find((w) => w.label === project.name);
  return typeof match?.workspace_id === "string" ? match.workspace_id : null;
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

function leadAgentName(workspace_id: string): string {
  return `lead-${workspace_id}`.toLowerCase().replace(/[^a-z0-9_-]/g, "-")
    .slice(0, 32);
}

type LeadPane = {
  pane_id: string;
  tab_id: string;
  agent?: string;
  agent_session?: { value: string } | null;
};

/** The panes of the workspace's Lead tab; empty when there is no such tab. */
async function leadPanes(workspace_id: string, run: Runner): Promise<LeadPane[]> {
  const listed = await herdr(run, ["tab", "list", "--workspace", workspace_id]);
  const tabs: Array<{ tab_id: string; label?: string }> = listed?.tabs ?? [];
  const leadTab = tabs.find((t) => t.label === "Lead");
  if (!leadTab) return [];
  const panes = await herdr(run, ["pane", "list", "--workspace", workspace_id]);
  return (panes?.panes ?? []).filter((p: LeadPane) => p.tab_id === leadTab.tab_id);
}

type Foreground = {
  shell_pid: number;
  foreground_process_group_id: number;
  foreground_processes: Array<{ pid: number; name: string }>;
};

async function foreground(pane: LeadPane, run: Runner): Promise<Foreground | null> {
  const info = await herdr(run, ["pane", "process-info", "--pane", pane.pane_id]);
  return info?.process_info ?? null;
}

/** The pane this command runs in; found by pid, as `HERDR_PANE_ID` is outdated in a moved pane. */
async function ownPane(panes: LeadPane[], run: Runner): Promise<LeadPane | null> {
  for (const pane of panes) {
    const info = await foreground(pane, run);
    if (info?.foreground_processes.some((p) => p.pid === Deno.pid)) return pane;
  }
  return null;
}

/** The session's agent changes only with the next message, not when the user switches it in OpenCode. */
async function shownLeadChat(project: Project, pane: LeadPane, run: Runner): Promise<string> {
  const id = pane.agent_session?.value;
  const agent = id && await sessionAgent(id, run);
  if (id && agent === LEAD_AGENT) return id;
  throw new Error(
    `Cannot use OpenCode in the Lead tab of "${project.name}": it shows ` +
      `${agent ? `a chat of agent "${agent}"` : "no Lead chat"}, so switch to the agent ` +
      `"${LEAD_AGENT}" and send a message there, or quit OpenCode and run \`sheepdog open\` again`,
  );
}

async function sessionAgent(id: string, run: Runner): Promise<string | undefined> {
  const r = await run("opencode", ["api", "get", `/api/session/${id}`]);
  if (r.code !== 0) {
    throw new Error(`Cannot read OpenCode session ${id}: ${(r.stderr || r.stdout).trim()}`);
  }
  return JSON.parse(r.stdout).data.agent;
}

/** `herdr agent start` needs the pane's shell in the foreground. */
async function refuseBusyPane(project: Project, pane: LeadPane, run: Runner): Promise<void> {
  const info = await foreground(pane, run);
  if (!info || info.foreground_process_group_id === info.shell_pid) return;
  const { foreground_processes: processes, foreground_process_group_id: leader } = info;
  const program = (processes.find((p) => p.pid === leader) ?? processes[0])?.name;
  throw new Error(
    `Cannot start the Lead: the Lead tab of "${project.name}" is busy with ` +
      `${program ?? "another program"}, quit it and run \`sheepdog open\` again`,
  );
}

async function createLeadTab(project: Project, workspace_id: string, run: Runner): Promise<string> {
  const place = ["--workspace", workspace_id, "--cwd", project.id];
  const r = await herdr(run, ["tab", "create", ...place, "--label", "Lead"]);
  return r.root_pane.pane_id;
}

type LeadSession = { id: string; lead: OpenResult["lead"] };

function openResult(
  workspace_id: string,
  lead_pane_id: string,
  { id, lead }: LeadSession,
  here = false,
): OpenResult {
  return { workspace_id, lead_pane_id, lead_session_id: id, lead, here };
}

async function resumeOrStartLead(project: Project, run: Runner): Promise<LeadSession> {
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
  return openResult(workspace_id, lead_pane_id, session);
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
