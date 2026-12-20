// Durable worker-event inbox between routing and Lead consumption. Deterministic ids,
// create-only appends and retained handled events make duplicate wakes idempotent.
import { join } from "@std/path";
import { createJson, readJsonc, writeJson } from "../json.ts";

/** Verified worker event awaiting Lead handling. */
export type InboxEvent = {
  /** `msg_<task id>_<seq>_<kind>`; also the idempotent OpenCode wake id. */
  id: string;
  task_id: string;
  /** Task transition count when seen; a later phase yields a new id. */
  seq: number;
  kind: "complete" | "blocked";
  socket_path: string;
  pane_id: string;
  /** Triggering Herdr status, or `dead` for a vanished worker. */
  agent_status: string;
  received_at: string;
  handled_at: string | null;
};

/** Caller-supplied fields; id and timestamps are derived. */
export type NewEvent = Omit<InboxEvent, "id" | "received_at" | "handled_at">;

function inboxDir(dataDir: string): string {
  return join(dataDir, "state", "inbox");
}

/** Deterministic id restricted to `[A-Za-z0-9_]` for safe file names and wake ids. */
export function eventId(
  { task_id, seq, kind }: Pick<InboxEvent, "task_id" | "seq" | "kind">,
): string {
  return `msg_${task_id}_${seq}_${kind}`.replace(/[^A-Za-z0-9_]/g, "_");
}

/** Records an event once; repeats return the stored event unchanged. */
export async function appendEventOnce(
  dataDir: string,
  event: NewEvent,
  { now = new Date() }: { now?: Date } = {},
): Promise<InboxEvent> {
  const stored: InboxEvent = {
    ...event,
    id: eventId(event),
    received_at: now.toISOString(),
    handled_at: null,
  };
  const path = eventFile(dataDir, stored.id);
  return await createJson(path, stored)
    ? stored
    : await readJsonc(path) as InboxEvent;
}

function eventFile(dataDir: string, id: string): string {
  return join(inboxDir(dataDir), `${id}.json`);
}

/** Unhandled events, oldest first. */
export async function listPending(dataDir: string): Promise<InboxEvent[]> {
  const pending: InboxEvent[] = [];
  try {
    for await (const f of Deno.readDir(inboxDir(dataDir))) {
      if (!f.isFile || !f.name.endsWith(".json")) continue;
      const e = await readJsonc(join(inboxDir(dataDir), f.name)) as InboxEvent;
      if (e.handled_at === null) pending.push(e);
    }
  } catch (e) {
    if (!(e instanceof Deno.errors.NotFound)) throw e;
  }
  return pending.sort((a, b) =>
    a.received_at.localeCompare(b.received_at) || a.id.localeCompare(b.id)
  );
}

/** Marks the event handled; the file stays so a late duplicate is still a no-op. */
export async function markHandled(
  dataDir: string,
  id: string,
  { now = new Date() }: { now?: Date } = {},
): Promise<void> {
  const path = eventFile(dataDir, id);
  const event = await readJsonc(path) as InboxEvent;
  if (event.handled_at === null) {
    await writeJson(path, { ...event, handled_at: now.toISOString() });
  }
}
