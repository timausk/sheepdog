// Shared JSONC reading and JSON persistence helpers. Writes use unique temporary files for
// atomic replacement.
import { parse } from "@std/jsonc";
import { dirname } from "@std/path";

/** Reads and parses a JSONC file. */
export async function readJsonc(path: string): Promise<unknown> {
  return parse(await Deno.readTextFile(path));
}

/** Atomically writes JSON via a unique temporary file and rename; the last writer wins. */
export async function writeJson(path: string, value: unknown): Promise<void> {
  await Deno.mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${crypto.randomUUID()}.tmp`;
  await Deno.writeTextFile(tmp, JSON.stringify(value, null, 2) + "\n");
  await Deno.rename(tmp, path);
}
