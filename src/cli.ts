import { TextLineStream } from "@std/streams";
import { join, resolve } from "@std/path";
import type { SemVer } from "@std/semver";
import { format, lessThan, parse, tryParse } from "@std/semver";
import type { Config, Project, Role } from "./project/config.ts";
import {
  configPath,
  DATA_SUBDIRS,
  defaultDataDir,
  loadConfig,
  readProjects,
  ROLES,
  saveConfig,
  saveProject,
} from "./project/config.ts";
import { assignId, locate, resolveProject } from "./project/identity.ts";
import { openLead } from "./herdr/open.ts";
import type { Runner } from "./run.ts";
import { run } from "./run.ts";

const HERDR_MIN_VERSION = "0.9.5"; // version the wake-up spike was verified on

const USAGE = `usage:
  sheepdog setup                 create private storage and verify Herdr/OpenCode (safe to re-run)
  sheepdog project add <path>    register an existing directory as a project
  sheepdog open <project>        open the project's Herdr workspace and start its Lead

env: SHEEPDOG_CONFIG overrides the config file path (default ${configPath()})`;

async function main(args: string[]): Promise<number> {
  const [cmd, sub, arg] = args;
  if (cmd === "setup") return await setup();
  if (cmd === "project" && sub === "add") {
    return await projectAdd(arg).then(() => 0);
  }
  if (cmd === "open") return await open(sub).then(() => 0);
  console.log(USAGE);
  return cmd && !["-h", "--help", "help"].includes(cmd) ? 2 : 0;
}

async function setup(): Promise<number> {
  const old = await readConfigIfAny();
  const storage = await askStorage(old);
  await initDataDir(storage.dataDir);
  await saveStorage(storage, old);

  // STEP 3: link the global Herdr plugin here (idempotent `herdr plugin link <repo>/plugin`).

  return reportProblems(await verifyIntegrations());
}

async function readConfigIfAny(): Promise<Config | null> {
  const exists = await Deno.stat(configPath()).then(() => true, () => false);
  return exists ? await loadConfig() : null;
}

type Storage = { root: string; dataDir: string };

async function askStorage(old: Config | null): Promise<Storage> {
  const root = expand(
    await ask(
      "Project root directory",
      old?.project_roots[0] ?? await suggestRoot(),
    ),
  );
  if (!await isDir(root)) {
    throw new Error(`Cannot use project root "${root}": not a directory`);
  }
  const dataDir = expand(
    await ask("Private data directory", old?.data_dir ?? defaultDataDir(root)),
  );
  return { root, dataDir };
}

async function isDir(path: string): Promise<boolean> {
  return (await Deno.stat(path).catch(() => null))?.isDirectory ?? false;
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

async function suggestRoot(): Promise<string> {
  const home = Deno.env.get("HOME") ?? "/";
  for (const name of ["Development", "dev", "src", "code", "projects"]) {
    if (await isDir(join(home, name))) return join(home, name);
  }
  return home;
}

/** Creates the data subdirectories and makes the data directory its own git repo. */
async function initDataDir(dataDir: string): Promise<void> {
  for (const sub of DATA_SUBDIRS) {
    await Deno.mkdir(join(dataDir, sub), { recursive: true });
  }
  await ensureGitRepo(dataDir);
}

async function ensureGitRepo(dir: string): Promise<void> {
  const top = await run("git", ["-C", dir, "rev-parse", "--show-toplevel"]);
  if (top.code === 0 && top.stdout.trim() === await Deno.realPath(dir)) return;
  const init = await run("git", ["init", "--quiet", dir]);
  if (init.code !== 0) {
    throw new Error(
      `Cannot initialise git repo "${dir}": ${init.stderr.trim()}`,
    );
  }
  console.log(`initialised git repo in ${dir} (no remote)`);
}

/** Saves the config with the chosen root first, keeping previously known roots. */
async function saveStorage(
  { root, dataDir }: Storage,
  old: Config | null,
): Promise<void> {
  const roots = [root, ...(old?.project_roots ?? []).filter((r) => r !== root)];
  await saveConfig({ data_dir: dataDir, project_roots: roots });
  console.log(`config: ${configPath()}\ndata:   ${dataDir}`);
}

function reportProblems(problems: string[]): number {
  for (const p of problems) console.error(p);
  if (problems.length === 0) console.log("herdr and opencode integration: ok");
  return problems.length ? 1 : 0;
}

/** Reports problems only; never installs or updates integrations. */
async function verifyIntegrations(): Promise<string[]> {
  const problems = await verifyHerdr(run);
  if ((await run("opencode", ["--version"])).code !== 0) {
    problems.push("Cannot find OpenCode: `opencode --version` failed");
  }
  return problems;
}

/** Herdr version and its OpenCode integration; the integration only if the version is readable. */
export async function verifyHerdr(run: Runner): Promise<string[]> {
  const version = await run("herdr", ["--version"]);
  const found = version.code === 0 ? findVersion(version.stdout) : undefined;
  if (!found) {
    return [
      `Cannot read Herdr version: ${
        (version.stderr || version.stdout).trim() || "no output"
      }`,
    ];
  }
  const problems = lessThan(found, parse(HERDR_MIN_VERSION))
    ? [`Herdr is too old: found ${format(found)}, need ${HERDR_MIN_VERSION}`]
    : [];
  return [...problems, ...await checkHerdrIntegration(run)];
}

/** The first x.y.z inside surrounding text, e.g. "herdr 0.9.5 (abc123)". */
function findVersion(text: string): SemVer | undefined {
  const match = text.match(/\d+\.\d+\.\d+/);
  return match ? tryParse(match[0]) : undefined;
}

async function checkHerdrIntegration(run: Runner): Promise<string[]> {
  const status = await run("herdr", ["integration", "status"]);
  const line = status.stdout.split("\n").find((l) => l.startsWith("opencode:"));
  if (line?.includes(": current")) return [];
  return [
    `Herdr OpenCode integration is not current: ${
      line ? `"${line}"` : "no opencode line"
    }, ` +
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
  const { data_dir } = await loadConfig();
  const projects = await readProjects(data_dir);
  const loc = await locate(dir, run);
  const old = projects.find((p) => p.path === loc.path);
  const id = old?.id ?? await assignId(loc, { projects, run });
  console.log(`project id: ${id}`);

  const project: Project = {
    id,
    path: loc.path,
    aliases: old?.aliases ?? [],
    checks: await askChecks(old?.checks),
    models: await pickModels(old),
    tracker: null,
  };
  console.log(`registered ${id}: ${await saveProject(data_dir, project)}`);
  return project;
}

/** Asks until the answer is not empty. */
async function askChecks(fallback?: string): Promise<string> {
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

/** Models from `opencode models`; none if the command fails. */
async function listModels(): Promise<string[]> {
  const listed = await run("opencode", ["models"]);
  return listed.code === 0
    ? listed.stdout.split("\n").filter((l) => l.includes("/"))
    : [];
}

function printModels(models: string[]): void {
  if (models.length) {
    models.forEach((m, i) => console.log(`${String(i + 1).padStart(3)}  ${m}`));
  } else {console.log(
      "no models detected via `opencode models`; enter provider/model manually",
    );}
}

/** Asks until the answer is a listed number or a provider/model. */
async function askModel(
  role: Role,
  models: string[],
  fallback?: string,
): Promise<string> {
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
  const { data_dir } = await loadConfig();
  const projects = await readProjects(data_dir);
  const project = await pickProject(query, { projects, ask, add: projectAdd });
  if (!project) return;

  const m = await openLead(project, { dataDir: data_dir, run });
  const lead = describeLead(project, m);
  console.log(
    `${project.id}: workspace ${m.workspace_id}, Lead pane ${m.lead_pane_id} (${lead})`,
  );
}

type Ask = (question: string, fallback?: string) => Promise<string>;

/**
 * Name → project for `open`: resolveProject, then ask among candidates, then treat the query as a
 * directory (registered path, else offer `add`). Null when the user declines `project add`.
 */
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
  const known = projects.map((p) => `"${p.id}"`).join(", ") || "none";
  throw new Error(`Unknown project "${query}": known projects are ${known}`);
}

async function askCandidate(
  query: string,
  candidates: Project[],
  ask: Ask,
): Promise<Project> {
  candidates.forEach((p, i) => console.log(`${i + 1}  ${p.id}`));
  const answer = await ask(`Which "${query}"?`);
  const project = candidates[Number(answer) - 1];
  if (!project) {
    throw new Error(`Cannot pick project: "${answer}" is not a listed number`);
  }
  return project;
}

/** The project registered at the directory, else offers `project add`; null if declined. */
async function projectAtPath(
  dir: string,
  { projects, ask, add }: {
    projects: Project[];
    ask: Ask;
    add: (path: string) => Promise<Project>;
  },
): Promise<Project | null> {
  const path = await Deno.realPath(dir);
  const registered = projects.find((p) => p.path === path);
  if (registered) return registered;
  const yes = /^y/i.test(
    await ask(`${path} is not registered. Run \`project add\`? (y/n)`, "y"),
  );
  return yes ? await add(path) : null;
}

function describeLead(
  project: Project,
  m: Awaited<ReturnType<typeof openLead>>,
): string {
  return {
    running: "Lead already running",
    resumed: `resumed Lead session ${m.lead_session_id}`,
    started:
      `started new Lead session ${m.lead_session_id}, ${project.models.lead}`,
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
