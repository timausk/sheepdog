import { writeJsonLine } from "../json.ts";

/** Appends one event with an `at` timestamp; a failed wake stays on record. */
export function logHookEvent(
  path: string,
  entry: Record<string, unknown>,
  { now = new Date() }: { now?: Date } = {},
): Promise<void> {
  return writeJsonLine(path, { at: now.toISOString(), ...entry });
}
