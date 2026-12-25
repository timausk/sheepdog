/** The `sheepdog` command line; only this module prints, results to stdout and problems to stderr. */
import { dirname, fromFileUrl, join, resolve } from "@std/path";
import type { SemVer } from "@std/semver";
import { format, lessThan, parse, tryParse } from "@std/semver";
import type { Config, Project, Role } from "./project/config.ts";
import {
  configHome,
  configPath,
  loadConfig,
  projectsDir,
  readProjects,
  ROLES,
  saveConfig,
  saveProject,
  stateDir,
} from "./project/config.ts";
import { projectContaining, projectName, resolveProject } from "./project/identity.ts";
import { fzf } from "./fzf.ts";
import { openLead, runLeadHere } from "./herdr/open.ts";
import { ensurePluginLinked, PLUGIN_ID } from "./herdr/plugin.ts";
import { ensureAgentsLinked } from "./opencode/agents.ts";
import type { Runner } from "./run.ts";
import { run } from "./run.ts";
import { closeWorker, sendFollowUp, startWorker } from "./worker/commands.ts";
import { hook } from "./worker/hook.ts";
import { resumeWorkers } from "./worker/wake.ts";

const HERDR_MIN_VERSION = "0.9.5"; // version the wake-up spike was verified on
const REPO_DIR = resolve(dirname(fromFileUrl(import.meta.url)), "..");
const PLUGIN_DIR = join(REPO_DIR, "plugin");
const AGENTS_DIR = join(REPO_DIR, "agents");

const USAGE = `usage:
  sheepdog setup                 create config and verify Herdr/OpenCode (safe to re-run)
  sheepdog project add <path>    register an existing directory as a project
  sheepdog open [project]        open the project's Herdr workspace and start its Lead
                                 (default: the project of the current folder)
  sheepdog config [project]      change the checks command or the model of one role
                                 (default: the project of the current folder)

lead and herdr:
  sheepdog start <project> coder|reviewer <brief-file>
                                 start a worker on the brief in its own tab
  sheepdog send <worker> <file> [--ok]
                                 send a follow-up; --ok allows a third fix round
  sheepdog close <worker>        close the worker's tab, delete its session and folder for good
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
  if (cmd === "open") return await open(sub);
  if (cmd === "config") return await changeConfig(sub).then(() => 0);
  if (cmd === "start") return await start(sub, arg, args[3]);
  if (cmd === "send") {
    const [worker, file] = args.slice(1).filter((a) => a !== "--ok");
    return await send(worker, file, args.includes("--ok"));
  }
  if (cmd === "close") return await close(sub);
  if (cmd === "hook") return await hook();
  console.log(USAGE);
  return cmd && !["-h", "--help", "help"].includes(cmd) ? 2 : 0;
}

/** Proposes the project root: the first of the usual folder names present in `home`, as spelled on disk. */
export async function suggestRoot(home = Deno.env.get("HOME") ?? "/"): Promise<string> {
  const found = await findCandidate(home, ["development", "dev", "src", "code", "projects"]);
  return found ? join(home, found) : home;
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

type Prompts = { ask: Ask; fzf: typeof fzf };

/** Asks for a role's model, `current` listed first; null when the user picks nothing. */
export async function pickModel(
  role: Role,
  models: string[],
  { current, ...prompts }: Prompts & { current?: string },
): Promise<string | null> {
  if (!models.length) {
    console.log("no models detected via `opencode models`; enter provider/model manually");
  }
  const options = models.length && current
    ? [current, ...models.filter((m) => m !== current)]
    : models;
  const question = `Model for ${role}${current ? ` [${current}]` : ""}`;
  return await pick(question, options, { ...prompts, typed: /^[^/\s]+\/\S+$/ });
}

/**
 * Asks for the model of every role; picking nothing keeps the one from `old`. Without one it asks
 * before retrying, as fzf reports Esc and Ctrl-C alike, and throws when the user declines.
 */
export async function pickModels(
  old: Project | undefined,
  { listModels, ...prompts }: Prompts & { listModels: () => Promise<string[]> },
): Promise<Record<Role, string>> {
  const models = await listModels();
  const picked = {} as Record<Role, string>;
  for (const role of ROLES) {
    const current = old?.models[role];
    let model = await pickModel(role, models, { current, ...prompts }) ?? current;
    while (!model) {
      if (/^n/i.test(await prompts.ask(`No model for ${role}. Try again? (Y/n)`))) {
        throw new Error(`Cannot register project: no model picked for ${role}`);
      }
      model = await pickModel(role, models, prompts) ?? undefined;
    }
    picked[role] = model;
  }
  return picked;
}

type Setting = "checks" | Role;
type Change = { project: Project; message: string };

/** Asks for one setting and its new value; saves nothing, and returns null when nothing changed. */
export async function changeSetting(
  project: Project,
  prompts: Prompts & { listModels: () => Promise<string[]> },
): Promise<Change | null> {
  const setting = await pickSetting(project, prompts);
  if (!setting) return null;
  return setting === "checks"
    ? await changeChecks(project, prompts.ask)
    : await changeModel(project, setting, prompts);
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

async function ask(question: string, fallback = ""): Promise<string> {
  await Deno.stdout.write(
    new TextEncoder().encode(
      `${question}${fallback ? ` [${fallback}]` : ""}: `,
    ),
  );
  const line = await readLine();
  if (line === null) throw new Error("Cannot read answer: stdin is closed");
  return line.trim() || fallback;
}

/** Reads one line byte by byte: a read-ahead would swallow the first keys meant for fzf. */
async function readLine(): Promise<string | null> {
  const bytes: number[] = [];
  const byte = new Uint8Array(1);
  while (await Deno.stdin.read(byte) !== null) {
    if (byte[0] === 10) return new TextDecoder().decode(new Uint8Array(bytes));
    bytes.push(byte[0]);
  }
  return bytes.length ? new TextDecoder().decode(new Uint8Array(bytes)) : null;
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

async function verifyIntegrations(
  runner: Runner,
): Promise<{ herdr: string[]; opencode: string[] }> {
  const herdr = await verifyHerdr(runner);
  const opencode = (await runner("opencode", ["--version"])).code !== 0
    ? ["Cannot find OpenCode: `opencode --version` failed"]
    : [];
  return { herdr, opencode };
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
    models: await pickModels(old, { ask, fzf, listModels }),
    tracker: null,
  };
  console.log(`registered ${name}: ${await saveProject(project)}`);
  return project;
}

async function askForChecksCommand(fallback?: string): Promise<string> {
  const checks = await ask("Checks command (e.g. `just check`)", fallback);
  if (!checks) console.log("this project has no checks");
  return checks;
}

async function listModels(): Promise<string[]> {
  const listed = await run("opencode", ["models"]);
  return listed.code === 0 ? listed.stdout.split("\n").filter((l) => l.includes("/")) : [];
}

/** Picks one option with fzf, else from a numbered list that also accepts an answer matching `typed`. */
async function pick(
  question: string,
  options: string[],
  { ask, fzf, typed }: Prompts & { typed?: RegExp },
): Promise<string | null> {
  const searched = options.length ? await fzf(question, options) : null;
  if (searched) return searched.picked;
  options.forEach((o, i) => console.log(`${String(i + 1).padStart(3)}  ${o}`));
  const expected = typed ? "number or provider/model" : "number";
  for (;;) {
    const answer = await ask(`${question} (${expected})`);
    if (!answer) return null;
    const picked = /^\d+$/.test(answer) ? options[Number(answer) - 1] : answer;
    if (picked && (options.includes(picked) || typed?.test(picked))) return picked;
    console.log(`enter a listed ${expected}`);
  }
}

async function changeConfig(query: string | undefined): Promise<void> {
  const project = await projectOrCurrent(query);
  if (!project) return;
  const change = await changeSetting(project, { ask, fzf, listModels });
  if (!change) {
    console.log(`${project.name}: nothing changed`);
    return;
  }
  await saveProject(change.project);
  console.log(`${project.name}: ${change.message}`);
}

/** The project meant by `query`, else the one of the current folder; null when the user declines `project add`. */
async function projectOrCurrent(query: string | undefined): Promise<Project | null> {
  const projects = await readProjects();
  if (query) return await pickProject(query, { projects, ask, add: projectAdd });
  const cwd = await Deno.realPath(Deno.cwd());
  const project = projectContaining(cwd, projects);
  if (!project) {
    throw new Error(
      `Cannot find a registered project for "${cwd}": pass a project name or path`,
    );
  }
  return project;
}

async function pickSetting(project: Project, prompts: Prompts): Promise<Setting | null> {
  const settings: Setting[] = ["checks", ...ROLES];
  const rows = settings.map((setting) => {
    const value = setting === "checks" ? project.checks || "none" : project.models[setting];
    return `${setting.padEnd(8)}  ${value}`;
  });
  const row = await pick(`Setting to change in ${project.name}`, rows, prompts);
  return settings.find((setting) => row?.startsWith(`${setting} `)) ?? null;
}

async function changeChecks(project: Project, ask: Ask): Promise<Change | null> {
  const checks = await ask("New checks command (empty = no checks)");
  if (checks === project.checks) return null;
  const now = checks ? `checks command is now \`${checks}\`` : "now has no checks";
  return {
    project: { ...project, checks },
    message: `${now}; takes effect the next time a Coder starts`,
  };
}

async function changeModel(
  project: Project,
  role: Role,
  { listModels, ...prompts }: Prompts & { listModels: () => Promise<string[]> },
): Promise<Change | null> {
  const current = project.models[role];
  const model = await pickModel(role, await listModels(), { current, ...prompts });
  if (!model || model === current) return null;
  const effect = role === "lead" ? "only in a new Lead chat" : `the next time a ${role} starts`;
  return {
    project: { ...project, models: { ...project.models, [role]: model } },
    message: `${role} now uses ${model}; takes effect ${effect}`,
  };
}

async function open(query: string | undefined): Promise<number> {
  const project = await projectOrCurrent(query);
  if (!project) return 0;

  const m = await openLead(project, { run });
  const lead = describeLead(project, m);
  console.log(
    `${project.name}: workspace ${m.workspace_id}, Lead pane ${m.lead_pane_id} (${lead})`,
  );
  const { workers, wakes } = await resumeWorkers(project.id, run, {
    leadChat: m.lead_session_id,
  });
  const listed = workers.map((w) => `${w.id} (round ${w.round})`).join(", ");
  console.log(`open workers: ${listed || "none"}`);
  for (const { worker, outcome, error } of wakes) {
    console.log(
      error
        ? `could not wake the Lead for ${worker}: ${error}`
        : `woke the Lead for ${worker}: ${outcome}`,
    );
  }
  return m.here ? await runLeadHere(project, m) : 0; // last, as it returns only when OpenCode exits
}

async function start(query?: string, role?: string, briefFile?: string): Promise<number> {
  if (!query || (role !== "coder" && role !== "reviewer") || !briefFile) {
    throw new Error(
      "Invalid arguments: usage is `sheepdog start <project> coder|reviewer <brief-file>`",
    );
  }
  const projects = await readProjects();
  const project = await pickProject(query, { projects, ask, add: projectAdd });
  if (!project) return 1;
  const worker = await startWorker({ project, role, briefFile }, run);
  console.log(`worker: ${worker.id}\nchecks: ${project.checks || "none"}`);
  return 0;
}

async function send(
  id: string | undefined,
  file: string | undefined,
  ok: boolean,
): Promise<number> {
  if (!id || !file) {
    throw new Error("Missing arguments: usage is `sheepdog send <worker> <file> [--ok]`");
  }
  const worker = await sendFollowUp({ id, file, ok }, run);
  console.log(`sent to ${id}: round ${worker.round}, fix rounds ${worker.fix_rounds}`);
  return 0;
}

async function close(id: string | undefined): Promise<number> {
  if (!id) throw new Error("Missing worker: usage is `sheepdog close <worker>`");
  const warning = await closeWorker(id, run);
  if (warning) {
    console.error(`sheepdog: closed ${id} and deleted its session, but ${warning}`);
    return 1;
  }
  console.log(`closed ${id}`);
  return 0;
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
