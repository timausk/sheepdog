import { writeJsonLine } from "../json.ts";

export function logHookEvent(
  path: string,
  entry: Record<string, unknown>,
  { now = new Date() }: { now?: Date } = {},
): Promise<void> {
  return writeJsonLine(path, { at: now.toISOString(), ...entry });
}
