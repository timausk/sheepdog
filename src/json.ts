// Shared JSONC reading and JSON persistence helpers.
import { parse } from "@std/jsonc";
import { dirname } from "@std/path";

/** Reads JSONC, so config files may carry comments. */
export async function readJsonc(path: string): Promise<unknown> {
  return parse(await Deno.readTextFile(path));
}

/** Appends one JSON line, creating the directory; `hook.log` is only ever appended to. */
export async function writeJsonLine(
  path: string,
  value: unknown,
): Promise<void> {
  await Deno.mkdir(dirname(path), { recursive: true });
  await Deno.writeTextFile(path, JSON.stringify(value) + "\n", {
    append: true,
    create: true,
  });
}

/** Replaces the file via a unique temp file and rename, so the last of concurrent writers wins. */
export async function writeJson(path: string, value: unknown): Promise<void> {
  await Deno.mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${crypto.randomUUID()}.tmp`;
  await Deno.writeTextFile(tmp, JSON.stringify(value, null, 2) + "\n");
  await Deno.rename(tmp, path);
}
