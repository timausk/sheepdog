import type { Project } from "./config.ts";
import type { Runner } from "../run.ts";

/** Remote host and repository path of a git remote URL. */
export type Remote = { host: string; path: string };

/** `git@host:a/b.git`, `ssh://git@host:22/a/b.git`, `https://host/a/b` → `{host, path: "a/b"}`. */
export function parseRemote(url: string): Remote | null {
  const m =
    url.match(/^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]+@)?([^/:]+)(?::\d*)?\/(.*)$/i) ??
      url.match(/^(?:[^@/]+@)?([^/:]+):(?!\/)(.*)$/);
  if (!m) return null;
  const path = m[2].replace(/\/+$/, "").replace(/\.git$/, "").replace(
    /^[/~]+/,
    "",
  );
  return path ? { host: m[1].toLowerCase(), path } : null;
}

/** Where a directory lives: its project ID without host, the remote host (null if none) and real path. */
export type Location = { id: string; host: string | null; path: string };

/** Locates a directory: real path, and project ID plus host from its git remote if any. */
export async function locate(dir: string, run: Runner): Promise<Location> {
  const path = await Deno.realPath(dir);
  const plain = { id: path, host: null, path };
  const git = (...args: string[]) => run("git", ["-C", path, ...args]);
  const prefix = await git("rev-parse", "--show-prefix");
  if (prefix.code !== 0) return plain;
  const remote = await findRemote(git);
  if (!remote) return plain;
  const sub = prefix.stdout.trim().replace(/\/+$/, "");
  return {
    id: sub ? `${remote.path}/${sub}` : remote.path,
    host: remote.host,
    path,
  };
}

/** The `origin` remote, else the first one; null if there is none or its URL is unparsable. */
async function findRemote(
  git: (...args: string[]) => ReturnType<Runner>,
): Promise<Remote | null> {
  const remotes = (await git("remote")).stdout.split("\n").filter(Boolean);
  const name = remotes.includes("origin") ? "origin" : remotes[0];
  if (!name) return null;
  return parseRemote((await git("remote", "get-url", name)).stdout.trim());
}

/**
 * Project ID for a new entry. The host is added only on a real collision: the same ID is
 * already registered for a checkout of a different host.
 */
export async function assignId(
  loc: Location,
  { projects, run }: { projects: Project[]; run: Runner },
): Promise<string> {
  const taken = (id: string) =>
    projects.find((p) => p.id === id && p.path !== loc.path);
  const other = taken(loc.id);
  if (!other) return loc.id;
  const otherHost = await locate(other.path, run).then(
    (l) => l.host,
    () => undefined,
  );
  if (loc.host === null || otherHost === undefined || otherHost === loc.host) {
    throw new Error(
      `Cannot register project "${loc.id}": already registered at "${other.path}", remove that entry if it moved`,
    );
  }
  const id = `${loc.host}/${loc.id}`;
  const again = taken(id);
  if (again) {
    throw new Error(
      `Cannot register project "${id}": already registered at "${again.path}"`,
    );
  }
  return id;
}

/** Last path segment of a project ID, the short name `open` accepts. */
export function lastSegment(id: string): string {
  return id.replace(/\/+$/, "").split("/").pop() ?? id;
}

/** §1 order: full ID → unique last segment → alias. Otherwise the caller asks among `candidates`. */
export function resolveProject(
  query: string,
  projects: Project[],
): { project: Project } | { candidates: Project[] } {
  const exact = projects.find((p) => p.id === query);
  if (exact) return { project: exact };
  const bySegment = projects.filter((p) => lastSegment(p.id) === query);
  if (bySegment.length === 1) return { project: bySegment[0] };
  const byAlias = projects.filter((p) => p.aliases.includes(query));
  if (byAlias.length === 1) return { project: byAlias[0] };
  return { candidates: bySegment.length ? bySegment : byAlias };
}
