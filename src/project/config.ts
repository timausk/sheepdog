import { join } from "@std/path";
import { readJsonc, writeJson } from "../json.ts";

/** Per-user pointer file: `${XDG_CONFIG_HOME:-~/.config}/sheepdog/config.jsonc`. */
export type Config = { data_dir: string; project_roots: string[] };

/** Agent role that gets its own model. */
export type Role = "lead" | "coder" | "reviewer";
/** Every role, in prompt order. */
export const ROLES: Role[] = ["lead", "coder", "reviewer"];

/** Private project entry: `<data_dir>/projects/<file>.jsonc`. Never holds secrets. */
export type Project = {
  id: string;
  path: string;
  aliases: string[];
  checks: string;
  models: Record<Role, string>;
  tracker: null;
};

/** Top-level directories of the private data dir. */
export const DATA_SUBDIRS = ["knowledge", "projects", "tasks", "state"];

/** Config file path; `SHEEPDOG_CONFIG` overrides the XDG default. */
export function configPath(): string {
  return Deno.env.get("SHEEPDOG_CONFIG") ??
    join(
      Deno.env.get("XDG_CONFIG_HOME") || join(home(), ".config"),
      "sheepdog",
      "config.jsonc",
    );
}

function home(): string {
  const h = Deno.env.get("HOME");
  if (!h) throw new Error("Cannot find home directory: HOME is not set");
  return h;
}

/** Visible on purpose: the data dir is its own private git repo. */
export function defaultDataDir(projectRoot: string): string {
  return join(projectRoot, "sheepdog-data");
}

/** Loads and validates the config file. */
export async function loadConfig(): Promise<Config> {
  const path = configPath();
  const c = await readConfigFile(path);
  if (typeof c?.data_dir !== "string" || !isStrings(c.project_roots)) {
    throw new Error(
      `Invalid config "${path}": needs "data_dir" (string) and "project_roots" (list of strings)`,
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

/** File of a project entry, derived from its ID. */
export function projectFile(dataDir: string, id: string): string {
  return join(
    dataDir,
    "projects",
    id.replace(/^\/+/, "").replace(/[^A-Za-z0-9._-]/g, "_") + ".jsonc",
  );
}

/** All project entries, sorted by ID. Missing directory = none. */
export async function readProjects(dataDir: string): Promise<Project[]> {
  const dir = join(dataDir, "projects");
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
  return projects.sort((a, b) => a.id.localeCompare(b.id));
}

/** One validated project entry; aliases default to none. */
async function readProject(path: string): Promise<Project> {
  const p = await readJsonc(path) as Project;
  if (typeof p?.id !== "string" || typeof p.path !== "string") {
    throw new Error(`Invalid project file "${path}": needs "id" and "path"`);
  }
  return { ...p, aliases: isStrings(p.aliases) ? p.aliases : [] };
}

/** Writes a project entry and returns its path; refuses to overwrite another project. */
export async function saveProject(
  dataDir: string,
  project: Project,
): Promise<string> {
  const path = projectFile(dataDir, project.id);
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
        `Cannot save project "${id}": "${path}" already holds project "${other?.id}", add an alias or rename it`,
      );
    }
  } catch (e) {
    if (!(e instanceof Deno.errors.NotFound)) throw e;
  }
}
