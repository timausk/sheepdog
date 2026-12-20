// Persistent project-to-Herdr workspace mappings, keyed by server socket and project. Reads
// reconcile legacy and per-project entries; writes preserve other projects' claims during
// ownership changes and migration.
import { encodeHex } from "@std/encoding/hex";
import { join } from "@std/path";
import { createJson, readJsonc, writeJson } from "../json.ts";

/** Project workspace and Lead on one Herdr server; socket-scoped ids disambiguate reused pane ids. */
export type WorkspaceMapping = {
  socket_path: string;
  workspace_id: string;
  lead_pane_id: string;
  project_id: string;
  /** OpenCode session of the Lead; resumed by `open` when the Lead process is gone. */
  lead_session_id: string | null;
};

/** Directory of the mapping: one file per (socket, project), so concurrent writers never collide. */
export function workspacesDir(dataDir: string): string {
  return join(dataDir, "state", "workspaces");
}

/** Step-2 single-file mapping; still read, migrated into `workspacesDir()` on the next save. */
export function legacyWorkspacesFile(dataDir: string): string {
  return join(dataDir, "state", "workspaces.json");
}

/** Reads sorted workspace mappings, resolving duplicate workspace claims to the newest save. */
export async function readWorkspaces(
  dataDir: string,
): Promise<WorkspaceMapping[]> {
  const entries = await readEntries(dataDir);
  const legacy = (await readLegacy(dataDir)).filter((l) =>
    !entries.some((e) => sameKey(e, l))
  );
  return latestWorkspaceClaims([...entries, ...legacy])
    .map(({ saved_at: _, ...m }) => m)
    .sort((a, b) =>
      a.socket_path.localeCompare(b.socket_path) ||
      a.project_id.localeCompare(b.project_id)
    );
}

function latestWorkspaceClaims(claims: StoredMapping[]): StoredMapping[] {
  return claims.filter((m) =>
    !claims.some((o) => claimsSameWorkspace(o, m) && isNewerClaim(o, m))
  );
}

type StoredMapping = WorkspaceMapping & { saved_at?: string };

async function readEntries(dataDir: string): Promise<StoredMapping[]> {
  const dir = workspacesDir(dataDir);
  const entries: StoredMapping[] = [];
  try {
    for await (const f of Deno.readDir(dir)) {
      if (f.isFile && f.name.endsWith(".json")) {
        entries.push(await readJsonc(join(dir, f.name)) as StoredMapping);
      }
    }
  } catch (e) {
    if (!(e instanceof Deno.errors.NotFound)) throw e;
  }
  return entries;
}

async function readLegacy(dataDir: string): Promise<StoredMapping[]> {
  try {
    return await readJsonc(legacyWorkspacesFile(dataDir)) as StoredMapping[];
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return [];
    throw e;
  }
}

function sameKey(a: WorkspaceMapping, b: WorkspaceMapping): boolean {
  return a.socket_path === b.socket_path && a.project_id === b.project_id;
}

function claimsSameWorkspace(
  a: WorkspaceMapping,
  b: WorkspaceMapping,
): boolean {
  return a.socket_path === b.socket_path && a.workspace_id === b.workspace_id &&
    a.project_id !== b.project_id;
}

/** Total order on saves: `saved_at`, then project ID, so exactly one claim is the newest. */
function isNewerClaim(a: StoredMapping, b: StoredMapping): boolean {
  const at = a.saved_at ?? "", bt = b.saved_at ?? "";
  return at !== bt ? at > bt : a.project_id > b.project_id;
}

/** Saves this project's mapping without deleting other projects' claims to the workspace. */
export async function saveWorkspace(
  dataDir: string,
  m: WorkspaceMapping,
  { now = new Date() }: { now?: Date } = {},
): Promise<void> {
  await migrateLegacy(dataDir);
  const stored: StoredMapping = { ...m, saved_at: now.toISOString() };
  await writeJson(await entryFile(dataDir, m), stored);
}

/** Copies step-2 entries into their own files (never over newer ones), then removes the old file. */
async function migrateLegacy(dataDir: string): Promise<void> {
  const legacy = await readLegacy(dataDir);
  if (!legacy.length) return;
  for (const m of legacy) await createJson(await entryFile(dataDir, m), m);
  try {
    await Deno.remove(legacyWorkspacesFile(dataDir));
  } catch (e) {
    if (!(e instanceof Deno.errors.NotFound)) throw e;
  }
}

async function entryFile(
  dataDir: string,
  m: WorkspaceMapping,
): Promise<string> {
  const key = new TextEncoder().encode(`${m.socket_path}\n${m.project_id}`);
  const hash = encodeHex(await crypto.subtle.digest("SHA-256", key));
  return join(workspacesDir(dataDir), `${hash.slice(0, 16)}.json`);
}
