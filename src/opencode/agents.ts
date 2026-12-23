// Links Sheepdog's agent definitions into OpenCode's config, so that OpenCode finds them.
import { dirname, join, resolve } from "@std/path";

/** The agents link after `setup`: created there, already right, or left alone as a clash. */
export type AgentsLinkResult =
  | { action: "created" | "ok"; path: string }
  | { action: "clash"; path: string; reason: string };

/** Links the repo's `agents/` into OpenCode's agents directory from setup; never overwrites. */
export async function ensureAgentsLinked(
  { agentsDir, configHome }: { agentsDir: string; configHome: string },
): Promise<AgentsLinkResult> {
  const source = await Deno.realPath(agentsDir);
  const path = join(configHome, "opencode", "agents", "sheepdog");
  const found = await Deno.lstat(path).catch(() => null);
  if (found) {
    const target = found.isSymlink ? await Deno.realPath(path).catch(() => null) : null;
    if (target === source) return { action: "ok", path };
    return { action: "clash", path, reason: await clashReason(path, found, source) };
  }
  await Deno.mkdir(dirname(path), { recursive: true });
  await Deno.symlink(source, path, { type: "dir" });
  return { action: "created", path };
}

async function clashReason(path: string, found: Deno.FileInfo, source: string): Promise<string> {
  if (!found.isSymlink) return `"${path}" already exists and is not a link`;
  const target = await Deno.readLink(path);
  const missing = await Deno.lstat(resolve(dirname(path), target)).catch(() => null) === null;
  return missing
    ? `"${path}" points to missing ${target}`
    : `"${path}" links to ${target}, expected ${source}`;
}
