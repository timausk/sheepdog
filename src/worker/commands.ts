/** The Lead's three commands: start a worker, send it a follow-up, close it. */
import { join } from "@std/path";
import type { Project } from "../project/config.ts";
import type { Runner } from "../run.ts";
import type { Worker, WorkerRole } from "./worker.ts";
import { protectedBranchReason } from "../herdr/branch.ts";
import { createSession, findWorkspace, herdr } from "../herdr/open.ts";
import { readVerdict, wakeIfMissed } from "./wake.ts";
import {
  claimWorkerDir,
  isWorkerPane,
  listPanes,
  openWorkers,
  readWorker,
  saveWorker,
  workerDir,
} from "./worker.ts";

const MAX_FIX_ROUNDS = 2;

const VERDICTS: Record<WorkerRole, string> = {
  coder: `"verdict: done" or "verdict: blocked <reason>"`,
  reviewer:
    `"verdict: approve" or "verdict: changes" for a review, "verdict: done" for any other ` +
    `job, or "verdict: blocked <reason>"`,
};

/** Moves the brief into the new worker's folder; after a refused or failed start it is still where it was. */
export async function startWorker(
  { project, role, briefFile }: { project: Project; role: WorkerRole; briefFile: string },
  run: Runner,
): Promise<Worker> {
  const brief = await readBrief(briefFile);
  if (role === "coder") await refuseCoder(project, run);
  const herdrPlace = await findHerdr(project, run);
  const diff = role === "reviewer" ? await uncommittedDiff(project, run) : null;

  const id = await claimWorkerDir(role);
  const dir = workerDir(id);
  const created: Created = {};
  let worker: Worker;
  try {
    await Deno.writeTextFile(join(dir, "brief.md"), brief);
    if (diff !== null) await Deno.writeTextFile(join(dir, "diff.patch"), diff);
    worker = await createWorker({ id, project, role, ...herdrPlace }, created, run);
    const checks = project.checks
      ? `The project's checks command is \`${project.checks}\`.`
      : "The project has no checks.";
    const context = role === "coder" ? checks : `The uncommitted diff is ${dir}/diff.patch.`;
    worker = await prompt(worker, `Read and execute ${dir}/brief.md. ${context}`, run);
  } catch (e) {
    const left = await undoStart(id, created, run);
    throw new Error([`Cannot start a worker: ${message(e)}`, ...left].join("; "));
  }
  await Deno.remove(briefFile).catch(() => {}); // the worker runs: a leftover draft is harmless
  await wakeIfMissed(worker, run);
  return worker;
}

/** Starts the next round in the same session. After a failure `file` is still there for a retry. */
export async function sendFollowUp(
  { id, file, ok = false }: { id: string; file: string; ok?: boolean },
  run: Runner,
): Promise<Worker> {
  const worker = await readWorker(id);
  if (worker.closed) throw new Error(`Cannot send to "${id}": it is closed`);
  const text = await readBrief(file);
  const fix_rounds = worker.fix_rounds + (await readVerdict(id) === "finished" ? 1 : 0);
  if (fix_rounds > worker.fix_rounds && fix_rounds > MAX_FIX_ROUNDS && !ok) {
    throw new Error(`Cannot send to "${id}": fix round ${fix_rounds} needs the user's OK and --ok`);
  }
  const pane_id = await settledPane(worker, run);

  const round = worker.round + 1;
  const lead_session_id = callerChat() ?? worker.lead_session_id;
  const next = { ...worker, pane_id, lead_session_id, round, fix_rounds, prompted: false };
  const dir = workerDir(id);
  const brief = join(dir, `brief-${round}.md`);
  let sent: Worker;
  await saveWorker(next);
  try {
    await renameIfExists(join(dir, "report.md"), join(dir, `report-${worker.round}.md`));
    await Deno.rename(file, brief);
    sent = await prompt(next, `Read and execute ${brief}.`, run);
  } catch (e) {
    // The prompt may still arrive late, so the new round stands. The old report stays renamed, which
    // also keeps a retry from counting as another fix.
    await saveWorker({ ...next, prompted: true });
    await Deno.writeTextFile(file, text);
    throw new Error(`Cannot send to "${id}": ${message(e)}`);
  }
  await wakeIfMissed(sent, run);
  return sent;
}

/** Deletes the session for good. Returns a warning if the tab may still be open, else null. */
export async function closeWorker(id: string, run: Runner): Promise<string | null> {
  const worker = await readWorker(id);
  await saveWorker({ ...worker, closed: true }); // first, so closing the tab wakes nobody
  try {
    const warning = await closeTab(worker, run);
    await deleteSession(worker.session_id, run);
    return warning;
  } catch (e) {
    await saveWorker(worker);
    throw new Error(`Cannot close "${id}": ${message(e)}`);
  }
}

/** Closes only what runs the worker's session: its saved pane id may name another pane by now. */
async function closeTab(worker: Worker, run: Runner): Promise<string | null> {
  const panes = await listPanes(run, "pane");
  const own = panes.find((p) => p.agent_session?.value === worker.session_id);
  if (own) {
    const shared = panes.some((p) => p !== own && p.tab_id === own.tab_id);
    await herdr(run, shared ? ["pane", "close", own.pane_id] : ["tab", "close", own.tab_id]);
    return null;
  }
  if (worker.socket_path !== Deno.env.get("HERDR_SOCKET_PATH")) {
    return `its tab may still be open in the Herdr session at ${worker.socket_path}`;
  }
  const unsure = panes.find((p) => p.pane_id === worker.pane_id && !p.agent_session);
  return unsure
    ? `tab ${unsure.tab_id} was left open, as it no longer runs the worker's session`
    : null;
}

async function readBrief(path: string): Promise<string> {
  return await Deno.readTextFile(path).catch((e) => {
    throw new Error(`Cannot read "${path}": ${message(e)}`);
  });
}

async function refuseCoder(project: Project, run: Runner): Promise<void> {
  const reason = await branchReason(project, run) ?? await changesReason(project, run) ??
    await openCoderReason(project);
  if (reason) throw new Error(`Cannot start a Coder for "${project.name}": ${reason}`);
}

async function branchReason(project: Project, run: Runner): Promise<string | null> {
  const ref = async (name: string) =>
    (await git(project, ["symbolic-ref", "--quiet", "--short", name], run)).stdout.trim();
  const defaultBranch = (await ref("refs/remotes/origin/HEAD")).replace(/^origin\//, "");
  const reason = protectedBranchReason(await ref("HEAD") || null, defaultBranch || null);
  return reason && `${reason} (switch to a feature branch)`;
}

/** Keeps two jobs out of one diff. */
async function changesReason(project: Project, run: Runner): Promise<string | null> {
  const status = await git(project, ["status", "--porcelain"], run);
  if (status.code !== 0) return `git status failed (${status.stderr.trim()})`;
  return status.stdout.trim()
    ? "the checkout has uncommitted changes (commit or stash them first)"
    : null;
}

async function openCoderReason(project: Project): Promise<string | null> {
  const open = (await openWorkers()).find((w) => w.project_id === project.id && w.role === "coder");
  return open ? `${open.id} is still open (\`sheepdog close ${open.id}\` ends it)` : null;
}

async function uncommittedDiff(project: Project, run: Runner): Promise<string> {
  const diff = await git(project, ["diff", "HEAD"], run);
  if (diff.code === 0) return diff.stdout;
  throw new Error(`Cannot start a Reviewer: git diff failed (${diff.stderr.trim()})`);
}

function git(project: Project, args: string[], run: Runner): ReturnType<Runner> {
  return run("git", ["-C", project.id, ...args]);
}

type HerdrPlace = { socket_path: string; workspace: string };

async function findHerdr(project: Project, run: Runner): Promise<HerdrPlace> {
  const socket_path = Deno.env.get("HERDR_SOCKET_PATH");
  if (!socket_path) throw new Error("Cannot start a worker: HERDR_SOCKET_PATH is not set");
  const workspace = await findWorkspace(project, run);
  if (workspace) return { socket_path, workspace };
  throw new Error(
    `No Herdr workspace for "${project.name}": run \`sheepdog open ${project.name}\` first`,
  );
}

/** What a start has created so far, for `undoStart()`. */
type Created = { session?: string; tab?: string };

/** Saves the record before the agent starts, so no running agent is unknown. */
async function createWorker(
  { id, project, role, socket_path, workspace }: HerdrPlace & {
    id: string;
    project: Project;
    role: WorkerRole;
  },
  created: Created,
  run: Runner,
): Promise<Worker> {
  const session = await createSession(project, `sheepdog/${role}`, project.models[role], run);
  created.session = session;
  const label = role === "coder" ? "Coder" : "Reviewer";
  const place = ["--workspace", workspace, "--cwd", project.id];
  const { tab, root_pane } = await herdrOrThrow(
    run,
    ["tab", "create", ...place, "--label", label, "--no-focus"],
  );
  created.tab = tab.tab_id;
  const worker: Worker = {
    id,
    project_id: project.id,
    role,
    socket_path,
    pane_id: root_pane.pane_id,
    session_id: session,
    lead_session_id: callerChat(),
    round: 1,
    fix_rounds: 0,
    prompted: false,
    closed: false,
  };
  await saveWorker(worker);
  const target = [id.toLowerCase(), "--kind", "opencode", "--pane", worker.pane_id];
  await herdrOrThrow(run, ["agent", "start", ...target, "--", "--session", session, project.id]);
  return worker;
}

/** Returns what it could not remove; the folder then stays. */
async function undoStart(id: string, { session, tab }: Created, run: Runner): Promise<string[]> {
  const left: string[] = [];
  if (tab) {
    await herdr(run, ["tab", "close", tab])
      .catch((e) => left.push(`tab ${tab} is still open: ${message(e)}`));
  }
  if (session) await deleteSession(session, run).catch((e) => left.push(message(e)));
  if (left.length === 0) await Deno.remove(workerDir(id), { recursive: true });
  return left;
}

/** Returns once the worker is working or in a popup, not when the job is done. */
async function prompt(worker: Worker, task: string, run: Runner): Promise<Worker> {
  const text = `${task} Write your report to ${workerDir(worker.id)}/report.md; ` +
    `its last line is exactly ${VERDICTS[worker.role]}.`;
  const until = ["--wait", "--until", "working", "--until", "blocked"];
  await herdrOrThrow(run, ["agent", "prompt", worker.pane_id, text, ...until]);
  const prompted = { ...worker, prompted: true };
  await saveWorker(prompted);
  return prompted;
}

async function settledPane(worker: Worker, run: Runner): Promise<string> {
  const pane = (await listPanes(run)).find((p) => isWorkerPane(worker, p));
  if (!pane) throw new Error(`Cannot send to "${worker.id}": its agent is gone`);
  if (!["idle", "done"].includes(pane.agent_status)) {
    const status = pane.agent_status === "blocked" ? "waiting in a popup" : pane.agent_status;
    throw new Error(`Cannot send to "${worker.id}": it is ${status}`);
  }
  return pane.pane_id;
}

/** A session that is already gone counts as deleted. */
async function deleteSession(id: string, run: Runner): Promise<void> {
  const { code, stdout, stderr } = await run("opencode", ["api", "delete", `/api/session/${id}`]);
  if (code === 0 || stdout.includes("SessionNotFoundError")) return;
  throw new Error(`Cannot delete OpenCode session ${id}: ${(stderr || stdout).trim()}`);
}

/** The OpenCode chat this command runs in; a pane id would not survive restarts and moves. */
function callerChat(): string | null {
  return Deno.env.get("OPENCODE_SESSION_ID") || null;
}

/** `herdr()` reports a missing target as null, which must not pass for success here. */
async function herdrOrThrow(run: Runner, args: string[]) {
  const result = await herdr(run, args);
  if (!result) throw new Error(`Command "herdr ${args[0]} ${args[1]}" failed: target not found`);
  return result;
}

async function renameIfExists(from: string, to: string): Promise<void> {
  await Deno.rename(from, to).catch((e) => {
    if (!(e instanceof Deno.errors.NotFound)) throw e;
  });
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
