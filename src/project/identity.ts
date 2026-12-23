// Names projects by their path and finds the project a user means by a name or path.
import { isAbsolute, relative, resolve } from "@std/path";
import type { Project } from "./config.ts";

/** Path relative to the first project root; outside it (or without roots) the absolute path. */
export function projectName(path: string, roots: string[]): string {
  if (!roots[0]) return path;
  const rel = relative(resolve(roots[0]), path);
  const inside = rel && rel !== ".." && !rel.startsWith("../") &&
    !isAbsolute(rel);
  return inside ? rel : path;
}

/** Last path segment of a project name, the short name `open` accepts. */
export function lastSegment(name: string): string {
  return name.replace(/\/+$/, "").split("/").pop() ?? name;
}

/** Exact name or path → unique last segment; otherwise the caller asks among `candidates`. */
export function resolveProject(
  query: string,
  projects: Project[],
): { project: Project } | { candidates: Project[] } {
  const exact = projects.find((p) => p.name === query || p.id === query);
  if (exact) return { project: exact };
  const bySegment = projects.filter((p) => lastSegment(p.name) === query);
  if (bySegment.length === 1) return { project: bySegment[0] };
  return { candidates: bySegment };
}

/** The project whose directory is or contains `path` (a real path); the innermost one when nested. */
export function projectContaining(path: string, projects: Project[]): Project | undefined {
  return projects.filter((p) => path === p.id || path.startsWith(`${p.id}/`))
    .sort((a, b) => b.id.length - a.id.length)[0];
}
