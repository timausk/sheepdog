import { dirname, join } from "@std/path";
import { readJsonc, writeJson } from "../json.ts";

/** Per-user config: `${XDG_CONFIG_HOME:-~/.config}/sheepdog/config.jsonc`. */
export type Config = { project_roots: string[] };

/** Role that picks its own model when a project is registered. */
export type Role = "lead" | "coder" | "reviewer";
/** Every role, in the order `project add` asks for models. */
export const ROLES: Role[] = ["lead", "coder", "reviewer"];

/** Registered project: `projects/<file>.jsonc` next to the config. Never holds secrets. */
export type Project = {
  id: string;
  name: string;
  checks: string;
  models: Record<Role, string>;
  tracker: null;
};

/** XDG config root: `XDG_CONFIG_HOME`, else `~/.config`; throws when `HOME` is unset. */
export function configHome(): string {
  return Deno.env.get("XDG_CONFIG_HOME") || join(home(), ".config");
}

/** Config file path; `SHEEPDOG_CONFIG` overrides the XDG default. */
export function configPath(): string {
  return Deno.env.get("SHEEPDOG_CONFIG") ??
    join(configHome(), "sheepdog", "config.jsonc");
}

/** Project entries live next to the config file, so `SHEEPDOG_CONFIG` moves them too. */
export function projectsDir(): string {
  return join(dirname(configPath()), "projects");
}

/** Machine state directory: always `~/.local/state/sheepdog`. */
export function stateDir(): string {
  return join(home(), ".local", "state", "sheepdog");
}

function home(): string {
  const h = Deno.env.get("HOME");
  if (!h) throw new Error("Cannot find home directory: HOME is not set");
  return h;
}

/** Loads the config file; throws when it is missing or malformed. */
export async function loadConfig(): Promise<Config> {
  const path = configPath();
  const c = await readConfigFile(path);
  if (!isStrings(c?.project_roots)) {
    throw new Error(
      `Invalid config "${path}": needs "project_roots" (list of strings)`,
    );
  }
  return c;
}

async function readConfigFile(path: string): Promise<Config> {
  try {
    return await readJsonc(path) as Config;
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) {
      throw new Error(
        `Cannot read config "${path}": file not found, run \`sheepdog setup\` first`,
      );
    }
    throw e;
  }
}

function isStrings(v: unknown): boolean {
  return Array.isArray(v) && v.every((s) => typeof s === "string");
}

/** Replaces the config file atomically, so a crash never leaves it half-written. */
export function saveConfig(config: Config): Promise<void> {
  return writeJson(configPath(), config);
}

/** File name for a project name (sanitised, `.jsonc`), inside the projects directory. */
export function projectFile(name: string): string {
  return join(
    projectsDir(),
    name.replace(/^\/+/, "").replace(/[^A-Za-z0-9._-]/g, "_") + ".jsonc",
  );
}

/** All project entries, sorted by name. Missing directory = none. */
export async function readProjects(): Promise<Project[]> {
  const dir = projectsDir();
  const projects: Project[] = [];
  try {
    for await (const entry of Deno.readDir(dir)) {
      if (entry.isFile && entry.name.endsWith(".jsonc")) {
        projects.push(await readProject(join(dir, entry.name)));
      }
    }
  } catch (e) {
    if (!(e instanceof Deno.errors.NotFound)) throw e;
  }
  return projects.sort((a, b) => a.name.localeCompare(b.name));
}

/** The project registered with this id; throws when none is. */
export async function projectById(id: string): Promise<Project> {
  const project = (await readProjects()).find((p) => p.id === id);
  if (!project) throw new Error(`No registered project with id "${id}"`);
  return project;
}

/** Reads one project entry; throws when `id` or `name` is missing. */
async function readProject(path: string): Promise<Project> {
  const p = await readJsonc(path) as Project;
  if (typeof p?.id !== "string" || typeof p.name !== "string") {
    throw new Error(`Invalid project file "${path}": needs "id" and "name"`);
  }
  return p;
}

/** Writes a project entry and returns its path; refuses to overwrite another project. */
export async function saveProject(project: Project): Promise<string> {
  const path = projectFile(project.name);
  await refuseOtherProject(path, project.id);
  await writeJson(path, project);
  return path;
}

/** Refuses a file-name clash with a different ID, so lookups by `id` stay correct. */
async function refuseOtherProject(path: string, id: string): Promise<void> {
  try {
    const other = await readJsonc(path) as Project;
    if (other?.id !== id) {
      throw new Error(
        `Cannot save project "${id}": "${path}" already holds project "${other?.id}", rename it`,
      );
    }
  } catch (e) {
    if (!(e instanceof Deno.errors.NotFound)) throw e;
  }
}
