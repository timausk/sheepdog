import { parse } from "@std/jsonc";
import { dirname } from "@std/path";

/** Reads and parses a JSONC file. */
export async function readJsonc(path: string): Promise<unknown> {
  return parse(await Deno.readTextFile(path));
}

/** Writes via a temp file and rename, so readers never see a half-written file. */
export async function writeJson(path: string, value: unknown): Promise<void> {
  await Deno.mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  await Deno.writeTextFile(tmp, JSON.stringify(value, null, 2) + "\n");
  await Deno.rename(tmp, path);
}
