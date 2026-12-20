import { dirname, join } from "@std/path";
import { readJsonc, writeJson } from "../json.ts";

/** Per-user config: `${XDG_CONFIG_HOME:-~/.config}/sheepdog/config.jsonc`. */
export type Config = { project_roots: string[] };

/** Agent role that gets its own model. */
export type Role = "lead" | "coder" | "reviewer";
/** Every role, in prompt order. */
export const ROLES: Role[] = ["lead", "coder", "reviewer"];

/** Registered project: `projects/<file>.jsonc` next to the config. Never holds secrets. */
export type Project = {
  id: string;
  name: string;
  checks: string;
  models: Record<Role, string>;
  tracker: null;
};

/** Config file path; `SHEEPDOG_CONFIG` overrides the XDG default. */
export function configPath(): string {
  return Deno.env.get("SHEEPDOG_CONFIG") ??
    join(
      Deno.env.get("XDG_CONFIG_HOME") || join(home(), ".config"),
      "sheepdog",
      "config.jsonc",
    );
}

/** Project entries live next to the config file. */
export function projectsDir(): string {
  return join(dirname(configPath()), "projects");
}

/** Machine state directory; `SHEEPDOG_STATE` overrides the XDG default. */
export function stateDir(): string {
  return Deno.env.get("SHEEPDOG_STATE") ??
    join(
      Deno.env.get("XDG_STATE_HOME") || join(home(), ".local", "state"),
      "sheepdog",
    );
}

function home(): string {
  const h = Deno.env.get("HOME");
  if (!h) throw new Error("Cannot find home directory: HOME is not set");
  return h;
}

/** Loads and validates the config file. */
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

/** Writes the config file. */
export function saveConfig(config: Config): Promise<void> {
  return writeJson(configPath(), config);
}

/** File of a project entry, derived from its name. */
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

/** One validated project entry. */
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

/** Throws if the file exists and holds a project with a different ID. */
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
