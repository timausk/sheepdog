import { assertEquals } from "@std/assert";
import type { Project } from "../project/config.ts";
import { openLead } from "./open.ts";
import type { Runner } from "../run.ts";
import { readWorkspaces } from "./state.ts";

const PROJECT: Project = {
  id: "owner/shop",
  path: "/repo",
  aliases: [],
  checks: "true",
  models: { lead: "anthropic/claude-x", coder: "a/b", reviewer: "a/b" },
  tracker: null,
};

/** Minimal fake Herdr server: workspaces, panes and agents keyed by id. */
function fakeHerdr() {
  const state = {
    workspaces: new Map<string, string>(), // id → label
    panes: new Map<string, string>(),
    agents: new Map<string, string>(), // pane → OpenCode session
    sessions: new Set<string>(),
    calls: [] as string[],
  };
  let created = 0;
  const raw = (stdout: string) =>
    Promise.resolve({ code: 0, stdout, stderr: "" });
  const ok = (result: unknown) => raw(JSON.stringify({ result }));
  const notFound = () =>
    Promise.resolve({
      code: 1,
      stdout: '{"error":{"code":"x_not_found"}}',
      stderr: "",
    });
  const run: Runner = (cmd, args) => {
    state.calls.push(`${cmd} ${args.slice(0, 2).join(" ")}`);
    const [a, b, id] = args;
    if (cmd === "opencode" && b === "post") {
      const sid = `ses_${++created}`;
      state.sessions.add(sid);
      return raw(JSON.stringify({ data: { id: sid } }));
    }
    if (cmd === "opencode") {
      const known = state.sessions.has(id.replace("/api/session/", ""));
      return Promise.resolve({ code: known ? 0 : 1, stdout: "", stderr: "" });
    }
    if (a === "status") return raw("status: running\nsocket: /sock\n");
    if (a === "workspace" && b === "get") {
      return state.workspaces.has(id)
        ? ok({ workspace: { label: state.workspaces.get(id) } })
        : notFound();
    }
    if (a === "pane" && b === "get") {
      return state.panes.has(id)
        ? ok({ pane: { workspace_id: state.panes.get(id) } })
        : notFound();
    }
    if (a === "agent" && b === "get") {
      const sid = state.agents.get(id);
      return sid
        ? ok({ agent: { agent: "opencode", agent_session: { value: sid } } })
        : notFound();
    }
    if (a === "workspace" && b === "create") {
      const ws = `w${state.workspaces.size + 1}`;
      state.workspaces.set(ws, args[args.indexOf("--label") + 1]);
      state.panes.set(`${ws}:p1`, ws);
      return ok({
        workspace: { workspace_id: ws },
        root_pane: { pane_id: `${ws}:p1` },
        tab: {},
      });
    }
    if (a === "agent" && b === "start") {
      state.agents.set(
        args[args.indexOf("--pane") + 1],
        args[args.indexOf("--session") + 1],
      );
      return ok({});
    }
    return ok({});
  };
  return { state, run };
}

Deno.test("openLead() creates the workspace once, then reuses it and the running Lead", async () => {
  const data = await Deno.makeTempDir();
  const { state, run } = fakeHerdr();

  const first = await openLead(PROJECT, { dataDir: data, run });
  assertEquals(first, {
    socket_path: "/sock",
    workspace_id: "w1",
    lead_pane_id: "w1:p1",
    project_id: "owner/shop",
    lead_session_id: "ses_1",
    lead: "started",
  });
  assertEquals(state.calls.includes("herdr agent start"), true);

  state.calls = [];
  assertEquals(
    (await openLead(PROJECT, { dataDir: data, run })).lead,
    "running",
  );
  assertEquals(
    state.calls.some((c) => c.includes("create") || c.includes("start")),
    false,
  );

  state.workspaces.clear();
  assertEquals(
    (await openLead(PROJECT, { dataDir: data, run })).workspace_id,
    "w1",
  );
  assertEquals((await readWorkspaces(data)).length, 1);
});

Deno.test("openLead() resumes the recorded Lead session, creating one only if it is gone", async () => {
  const data = await Deno.makeTempDir();
  const { state, run } = fakeHerdr();
  await openLead(PROJECT, { dataDir: data, run });

  state.agents.clear(); // Lead process exited
  const resumed = await openLead(PROJECT, { dataDir: data, run });
  assertEquals([resumed.lead, resumed.lead_session_id], ["resumed", "ses_1"]);
  assertEquals(state.agents.get("w1:p1"), "ses_1");
  assertEquals(state.sessions.size, 1);

  state.agents.clear();
  state.workspaces.clear(); // workspace closed too: the session still follows the project
  assertEquals(
    (await openLead(PROJECT, { dataDir: data, run })).lead_session_id,
    "ses_1",
  );

  state.agents.clear();
  state.sessions.clear(); // session deleted in OpenCode
  const fresh = await openLead(PROJECT, { dataDir: data, run });
  assertEquals([fresh.lead, fresh.lead_session_id], ["started", "ses_2"]);
  assertEquals((await readWorkspaces(data))[0].lead_session_id, "ses_2");
});

Deno.test("openLead() does not reuse a workspace whose label belongs to another project", async () => {
  const data = await Deno.makeTempDir();
  const { state, run } = fakeHerdr();
  await openLead(PROJECT, { dataDir: data, run });

  state.workspaces.set("w1", "other/project"); // id recycled by another workspace
  const m = await openLead(PROJECT, { dataDir: data, run });
  assertEquals([m.workspace_id, m.lead_pane_id], ["w2", "w2:p1"]);
  assertEquals((await readWorkspaces(data)).map((w) => w.workspace_id), [
    "w2",
  ]);
});
