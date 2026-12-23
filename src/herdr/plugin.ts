// Links Sheepdog's plugin into Herdr, so that Herdr runs `sheepdog hook` on its events.
import type { Runner } from "../run.ts";
import { herdr } from "./open.ts";

export const PLUGIN_ID = "sheepdog.hook";

export type PluginLinkResult = {
  action: "linked" | "already-linked";
  path: string;
};

/** Links the local Herdr plugin from setup unless already linked; never updates plugins. */
export async function ensurePluginLinked(
  run: Runner,
  { pluginDir, id = PLUGIN_ID }: { pluginDir: string; id?: string },
): Promise<PluginLinkResult> {
  const path = await Deno.realPath(pluginDir);
  const listed = await herdr(run, ["plugin", "list", "--json"]);
  const plugins: Array<{ plugin_id?: unknown; plugin_root?: unknown }> =
    Array.isArray(listed?.plugins) ? listed.plugins : [];
  const existing = plugins.find((p) => p.plugin_id === id);
  if (existing) {
    const root = existing.plugin_root;
    const existingPath = typeof root === "string"
      ? await Deno.realPath(root).catch(() => root)
      : null;
    if (existingPath === path) {
      return { action: "already-linked", path };
    }
    throw new Error(
      `Cannot link Herdr plugin "${id}": already linked at "${existing.plugin_root}", unlink it first`,
    );
  }
  await herdr(run, ["plugin", "link", path]);
  return { action: "linked", path };
}
