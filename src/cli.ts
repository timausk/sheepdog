/** The `sheepdog` command line; only this module prints, results to stdout and problems to stderr. */
import { TextLineStream } from "@std/streams";
import { dirname, fromFileUrl, join, resolve } from "@std/path";
import type { SemVer } from "@std/semver";
import { format, lessThan, parse, tryParse } from "@std/semver";
import type { Config, Project, Role } from "./project/config.ts";
import {
  configHome,
  configPath,
  loadConfig,
  projectById,
  projectsDir,
  readProjects,
  ROLES,
  saveConfig,
  saveProject,
  stateDir,
} from "./project/config.ts";
import { projectName, resolveProject } from "./project/identity.ts";
import { openLead } from "./herdr/open.ts";
import { ensurePluginLinked, PLUGIN_ID } from "./herdr/plugin.ts";
import { ensureAgentsLinked } from "./opencode/agents.ts";
import { startTask } from "./herdr/start.ts";
import { hook } from "./hook/hook.ts";
import type { Resume } from "./hook/resume.ts";
import { resumeProject } from "./hook/resume.ts";
import type { Runner } from "./run.ts";
import { run } from "./run.ts";
import { checksPassed, checksTask } from "./task/checks.ts";
import { startReview } from "./task/review.ts";
import { readTask, taskDir, transitionTask } from "./task/task.ts";
import { fixTask } from "./task/fix.ts";
import { cleanTask } from "./task/clean.ts";
import { closeWorkerTabs, deleteWorkerSessions } from "./task/worker_cleanup.ts";

const HERDR_MIN_VERSION = "0.9.5"; // version the wake-up spike was verified on
const REPO_DIR = resolve(dirname(fromFileUrl(import.meta.url)), "..");
const PLUGIN_DIR = join(REPO_DIR, "plugin");
const AGENTS_DIR = join(REPO_DIR, "agents");

const USAGE = `usage:
  sheepdog setup                 create config and verify Herdr/OpenCode (safe to re-run)
  sheepdog project add <path>    register an existing directory as a project
  sheepdog open <project>        open the project's Herdr workspace and start its Lead

lead and herdr:
  sheepdog task start <project> <brief-file>
                                 start a Coder on the brief in the project workspace
  sheepdog checks <task-id>      run the project's checks for a coding task, log to checks.log
  sheepdog review <task-id>      start a fresh Reviewer on the task's diff, task: checks → review
  sheepdog task fix <task-id> <fix-brief>
                                 re-engage the task's Coder on a fix round, task back to coding
  sheepdog task done <task-id> [--no-review]
                                 close a reviewed task; --no-review: one with green checks
  sheepdog task clean <task-id> [--closed]
                                 remove a done task's working files, or its whole directory
  sheepdog hook                  run a Herdr plugin hook

env: SHEEPDOG_CONFIG overrides the config file path (default ${configPath()})
state: ${stateDir()}`;

/** Sends one argv to the matching command; returns the exit code. */
export async function main(args: string[]): Promise<number> {
  const [cmd, sub, arg] = args;
  if (cmd === "setup") return await setup();
  if (cmd === "project" && sub === "add") {
    return await projectAdd(arg).then(() => 0);
  }
  if (cmd === "open") return await open(sub).then(() => 0);
  if (cmd === "task" && sub === "start") return await taskStart(arg, args[3]);
  if (cmd === "task" && sub === "fix") return await taskFix(arg, args[3]);
  if (cmd === "task" && sub === "done") {
    const rest = args.slice(2);
    return await taskDone(rest.find((a) => !a.startsWith("--")), {
      noReview: rest.includes("--no-review"),
    });
  }
  if (cmd === "task" && sub === "clean") {
    const rest = args.slice(2);
    return await taskClean(rest.find((a) => !a.startsWith("--")), {
      closed: rest.includes("--closed"),
    });
  }
  if (cmd === "checks") return await checks(sub);
  if (cmd === "review") return await review(sub);
  if (cmd === "hook") return await hook();
  if (cmd === "task") {
    console.error(
      `sheepdog: unknown task command "${sub ?? ""}": use \`sheepdog task start|fix|done|clean\``,
    );
    return 2;
  }
  console.log(USAGE);
  return cmd && !["-h", "--help", "help"].includes(cmd) ? 2 : 0;
}

async function setup(): Promise<number> {
  const old = await readConfigIfAny();
  const root = await askRoot(old);
  await createStorageDirs();
  await saveStorage(root, old);

  const result = await setupPluginLink(run, { pluginDir: PLUGIN_DIR });
  if (result.problems.length === 0) console.log(result.message);
  const agents = await ensureAgentsLinked({ agentsDir: AGENTS_DIR, configHome: configHome() });
  if (agents.action === "created") {
    console.log(
      `OpenCode agents ${agents.path} linked, run \`opencode service restart\` to pick them up`,
    );
  } else if (agents.action === "ok") {
    console.log(`OpenCode agents already linked at ${agents.path}`);
  }
  return reportProblems(
    agents.action === "clash" ? [...result.problems, agents.reason] : result.problems,
  );
}

async function readConfigIfAny(): Promise<Config | null> {
  const exists = await Deno.stat(configPath()).then(() => true, () => false);
  return exists ? await loadConfig() : null;
}

async function askRoot(old: Config | null): Promise<string> {
  const defaultRoot = old?.project_roots[0] ?? await suggestRoot();
  const entered = expand(await ask("Project root directory", tilde(defaultRoot)));
  if (!await isDir(entered)) {
    throw new Error(`Cannot use project root "${entered}": not a directory`);
  }
  return await Deno.realPath(entered);
}

async function isDir(path: string): Promise<boolean> {
  return (await Deno.stat(path).catch(() => null))?.isDirectory ?? false;
}

function tilde(path: string): string {
  const home = Deno.env.get("HOME") ?? "/";
  return path === home || path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

function expand(p: string): string {
  return resolve(
    p === "~" || p.startsWith("~/") ? Deno.env.get("HOME") + p.slice(1) : p,
  );
}

let lines: AsyncIterator<string> | undefined;

async function ask(question: string, fallback = ""): Promise<string> {
  lines ??= Deno.stdin.readable.pipeThrough(new TextDecoderStream())
    .pipeThrough(new TextLineStream())[Symbol.asyncIterator]();
  await Deno.stdout.write(
    new TextEncoder().encode(
      `${question}${fallback ? ` [${fallback}]` : ""}: `,
    ),
  );
  const line = await lines.next();
  if (line.done) throw new Error("Cannot read answer: stdin is closed");
  return line.value.trim() || fallback;
}

/** Proposes the project root: the first of the usual folder names present in `home`, as spelled on disk. */
export async function suggestRoot(home = Deno.env.get("HOME") ?? "/"): Promise<string> {
  const found = await findCandidate(home, ["development", "dev", "src", "code", "projects"]);
  return found ? join(home, found) : home;
}

/** The entries of `home` under the first candidate name that has one, matched case-insensitively. */
async function findCandidate(home: string, names: string[]): Promise<string | null> {
  const dirs = await readDirNames(home);
  for (const name of names) {
    // Order matters: the first candidate wins; sort matches by their on-disk name.
    const match = dirs.filter((dir) => dir.toLowerCase() === name).sort()[0];
    if (match) return match;
  }
  return null;
}

async function readDirNames(home: string): Promise<string[]> {
  const names: string[] = [];
  try {
    for await (const entry of Deno.readDir(home)) {
      if (entry.isDirectory) names.push(entry.name);
    }
  } catch {
    // unreadable home: no candidates
  }
  return names;
}

async function createStorageDirs(): Promise<void> {
  await Deno.mkdir(projectsDir(), { recursive: true });
  for (const sub of ["tasks", "state"]) {
    await Deno.mkdir(join(stateDir(), sub), { recursive: true });
  }
}

async function saveStorage(root: string, old: Config | null): Promise<void> {
  const roots = [root, ...(old?.project_roots ?? []).filter((r) => r !== root)];
  await saveConfig({ project_roots: roots });
  console.log(
    `config: ${configPath()}\nprojects: ${projectsDir()}\nstate: ${stateDir()}`,
  );
}

function reportProblems(problems: string[]): number {
  for (const p of problems) console.error(p);
  if (problems.length === 0) console.log("herdr and opencode integration: ok");
  return problems.length ? 1 : 0;
}

export async function setupPluginLink(
  runner: Runner,
  { pluginDir }: { pluginDir: string },
): Promise<{ problems: string[]; message: string }> {
  const integrations = await verifyIntegrations(runner);
  const problems = [...integrations.herdr, ...integrations.opencode];
  if (integrations.herdr.length > 0) {
    return {
      problems,
      message: `skipped Herdr plugin link: ${integrations.herdr.join("; ")}`,
    };
  }
  const plugin = await ensurePluginLinked(runner, { pluginDir });
  const message = plugin.action === "linked"
    ? `linked Herdr plugin ${PLUGIN_ID} at ${plugin.path}`
    : `Herdr plugin ${PLUGIN_ID} already linked at ${plugin.path}`;
  return { problems, message };
}

async function verifyIntegrations(
  runner: Runner,
): Promise<{ herdr: string[]; opencode: string[] }> {
  const herdr = await verifyHerdr(runner);
  const opencode = (await runner("opencode", ["--version"])).code !== 0
    ? ["Cannot find OpenCode: `opencode --version` failed"]
    : [];
  return { herdr, opencode };
}

export async function verifyHerdr(run: Runner): Promise<string[]> {
  const version = await run("herdr", ["--version"]);
  const found = version.code === 0 ? findVersion(version.stdout) : undefined;
  if (!found) {
    return [
      `Cannot read Herdr version: ${(version.stderr || version.stdout).trim() || "no output"}`,
    ];
  }
  const problems = lessThan(found, parse(HERDR_MIN_VERSION))
    ? [`Herdr is too old: found ${format(found)}, need ${HERDR_MIN_VERSION}`]
    : [];
  return [...problems, ...await checkHerdrIntegration(run)];
}

function findVersion(text: string): SemVer | undefined {
  const match = text.match(/\d+\.\d+\.\d+/);
  return match ? tryParse(match[0]) : undefined;
}

async function checkHerdrIntegration(run: Runner): Promise<string[]> {
  const status = await run("herdr", ["integration", "status"]);
  const line = status.stdout.split("\n").find((l) => l.startsWith("opencode:"));
  if (line?.includes(": current")) return [];
  return [
    `Herdr OpenCode integration is not current: ${line ? `"${line}"` : "no opencode line"}, ` +
    "run `herdr integration install opencode` yourself",
  ];
}

async function projectAdd(dir: string | undefined): Promise<Project> {
  if (!dir) {
    throw new Error("Missing path: usage is `sheepdog project add <path>`");
  }
  if (!await isDir(dir)) {
    throw new Error(`Cannot add project "${dir}": not a directory`);
  }
  const config = await loadConfig();
  const projects = await readProjects();
  const path = await Deno.realPath(dir);
  const old = projects.find((p) => p.id === path);
  const name = old?.name ?? projectName(path, config.project_roots);
  console.log(`project: ${name} (${path})`);

  const project: Project = {
    id: path,
    name,
    checks: await askForChecksCommand(old?.checks),
    models: await pickModels(old),
    tracker: null,
  };
  console.log(`registered ${name}: ${await saveProject(project)}`);
  return project;
}

async function askForChecksCommand(fallback?: string): Promise<string> {
  let checks = "";
  while (!checks) {
    checks = await ask("Checks command (e.g. `just check`)", fallback);
  }
  return checks;
}

async function pickModels(old?: Project): Promise<Record<Role, string>> {
  const models = await listModels();
  printModels(models);
  const picked = {} as Record<Role, string>;
  for (const role of ROLES) {
    picked[role] = await askModel(role, models, old?.models[role]);
  }
  return picked;
}

async function listModels(): Promise<string[]> {
  const listed = await run("opencode", ["models"]);
  return listed.code === 0 ? listed.stdout.split("\n").filter((l) => l.includes("/")) : [];
}

function printModels(models: string[]): void {
  if (!models.length) {
    console.log(
      "no models detected via `opencode models`; enter provider/model manually",
    );
    return;
  }
  models.forEach((m, i) => console.log(`${String(i + 1).padStart(3)}  ${m}`));
}

async function askModel(role: Role, models: string[], fallback?: string): Promise<string> {
  for (;;) {
    const answer = await ask(
      `Model for ${role} (number or provider/model)`,
      fallback,
    );
    const model = /^\d+$/.test(answer) ? models[Number(answer) - 1] : answer;
    if (model && /^[^/\s]+\/\S+$/.test(model)) return model;
    console.log("enter a listed number or provider/model");
  }
}

async function open(query: string | undefined): Promise<void> {
  if (!query) {
    throw new Error("Missing project: usage is `sheepdog open <project>`");
  }
  const projects = await readProjects();
  const project = await pickProject(query, { projects, ask, add: projectAdd });
  if (!project) return;

  const m = await openLead(project, { run });
  const lead = describeLead(project, m);
  console.log(
    `${project.name}: workspace ${m.workspace_id}, Lead pane ${m.lead_pane_id} (${lead})`,
  );
  const resume = await resumeProject(project, { session: m.lead_session_id, run });
  printResume(resume);
}

function printResume({ tasks, wakes }: Resume): void {
  console.log(
    `open tasks: ${tasks.map((t) => `${t.id} (${t.state})`).join(", ") || "none"}`,
  );
  for (const { task, wake } of wakes) {
    console.log(
      wake.ok
        ? `woke the Lead for ${task.id}`
        : `could not wake the Lead for ${task.id}: ${wake.reason}`,
    );
  }
}

async function taskStart(
  query: string | undefined,
  briefFile: string | undefined,
): Promise<number> {
  if (!query || !briefFile) {
    throw new Error(
      "Missing arguments: usage is `sheepdog task start <project> <brief-file>`",
    );
  }
  const content = await Deno.readTextFile(briefFile).catch(() => null);
  if (content === null) {
    throw new Error(`Cannot read brief "${briefFile}"`);
  }
  const projects = await readProjects();
  const project = await pickProject(query, { projects, ask, add: projectAdd });
  if (!project) return 0;
  const task = await startTask(project, briefFile, run);
  console.log(task.id);
  return 0;
}

async function taskFix(
  taskId: string | undefined,
  briefFile: string | undefined,
): Promise<number> {
  if (!taskId || !briefFile) {
    throw new Error("Missing arguments: usage is `sheepdog task fix <task-id> <fix-brief>`");
  }
  const brief = await Deno.readTextFile(briefFile).catch(() => null);
  if (brief === null) {
    throw new Error(`Cannot read fix brief "${briefFile}"`);
  }
  const moved = await fixTask(taskId, brief, run);
  console.log(`fix round ${moved.round} started for ${moved.id}, see ${taskDir(moved.id)}`);
  return 0;
}

async function taskDone(
  taskId: string | undefined,
  { noReview }: { noReview: boolean },
): Promise<number> {
  if (!taskId) {
    throw new Error("Missing task: usage is `sheepdog task done <task-id> [--no-review]`");
  }
  const task = await readTask(taskId);
  const skip = noReview && task.state === "checks";
  if (task.state !== "review" && !skip) {
    throw new Error(`Cannot close "${taskId}": it is ${task.state}, not review`);
  }
  if (skip && !await checksPassed(task)) {
    throw new Error(`Cannot close "${taskId}": its checks.log does not end with exit: 0`);
  }
  const moved = await transitionTask(taskId, { to: "done" });
  if (!moved.ok) throw new Error(moved.reason);
  console.log(`${moved.task.id} done`);
  printWarnings(await closeWorkerTabs(moved.task, run));
  return 0;
}

async function taskClean(
  taskId: string | undefined,
  { closed }: { closed: boolean },
): Promise<number> {
  if (!taskId) {
    throw new Error("Missing task: usage is `sheepdog task clean <task-id> [--closed]`");
  }
  const task = await readTask(taskId); // read first: --closed removes the saved session ids
  const removed = await cleanTask(taskId, { closed });
  if (removed.length === 0) console.log(`${taskId}: nothing to clean`);
  for (const path of removed) console.log(`removed ${path}`);
  printWarnings(await deleteWorkerSessions(task, run));
  return 0;
}

function printWarnings(warnings: string[]): void {
  for (const warning of warnings) console.error(`sheepdog: ${warning}`);
}

async function checks(taskId: string | undefined): Promise<number> {
  if (!taskId) {
    throw new Error("Missing task: usage is `sheepdog checks <task-id>`");
  }
  const task = await readTask(taskId);
  const project = await projectById(task.project_id);
  const result = await checksTask(taskId, project, run);
  if (result.passed) {
    console.log("checks passed");
    return 0;
  }
  console.log(`checks failed (exit ${result.code}), see ${result.log}`);
  return 1;
}

async function review(taskId: string | undefined): Promise<number> {
  if (!taskId) {
    throw new Error("Missing task: usage is `sheepdog review <task-id>`");
  }
  const task = await readTask(taskId);
  const project = await projectById(task.project_id);
  const moved = await startReview(taskId, project, run);
  console.log(`review started for ${moved.id} round ${moved.round}, see ${taskDir(moved.id)}`);
  return 0;
}

type Ask = (question: string, fallback?: string) => Promise<string>;

/** Name → project for `open`; null when the user declines `project add`. */
export async function pickProject(
  query: string,
  { projects, ask, add }: {
    projects: Project[];
    ask: Ask;
    add: (path: string) => Promise<Project>;
  },
): Promise<Project | null> {
  const found = resolveProject(query, projects);
  if ("project" in found) return found.project;
  if (found.candidates.length) {
    return await askCandidate(query, found.candidates, ask);
  }
  if (await isDir(query)) {
    return await projectAtPath(query, { projects, ask, add });
  }
  const known = projects.map((p) => `"${p.name}"`).join(", ") || "none";
  throw new Error(`Unknown project "${query}": known projects are ${known}`);
}

async function askCandidate(query: string, candidates: Project[], ask: Ask): Promise<Project> {
  candidates.forEach((p, i) => console.log(`${i + 1}  ${p.name}`));
  const answer = await ask(`Which "${query}"?`);
  const project = candidates[Number(answer) - 1];
  if (!project) {
    throw new Error(`Cannot pick project: "${answer}" is not a listed number`);
  }
  return project;
}

async function projectAtPath(
  dir: string,
  { projects, ask, add }: {
    projects: Project[];
    ask: Ask;
    add: (path: string) => Promise<Project>;
  },
): Promise<Project | null> {
  const path = await Deno.realPath(dir);
  const registered = projects.find((p) => p.id === path);
  if (registered) return registered;
  const yes = /^y/i.test(
    await ask(`${path} is not registered. Run \`project add\`? (y/n)`, "y"),
  );
  return yes ? await add(path) : null;
}

function describeLead(project: Project, m: Awaited<ReturnType<typeof openLead>>): string {
  return {
    running: "Lead already running",
    resumed: `resumed Lead session ${m.lead_session_id}`,
    started: `started new Lead session ${m.lead_session_id}, ${project.models.lead}`,
  }[m.lead];
}

if (import.meta.main) {
  try {
    Deno.exit(await main(Deno.args));
  } catch (e) {
    console.error(`sheepdog: ${e instanceof Error ? e.message : e}`);
    Deno.exit(1);
  }
}
