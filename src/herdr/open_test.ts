import { assertEquals, assertRejects } from "@std/assert";
import { FakeTools, PROJECT } from "../worker/testing.ts";
import { openLead } from "./open.ts";

const SHELL = { pid: 10, name: "zsh" };

/** Herdr with a Lead tab of one pane, and OpenCode with the Lead chat `ses_old`. */
function leadTab(
  { processes = [SHELL], pane = {}, agent = "sheepdog/lead" }: {
    processes?: Array<{ pid: number; name: string }>;
    pane?: Record<string, unknown>;
    agent?: string;
  },
): FakeTools {
  const tools = new FakeTools();
  const answer = (value: unknown) => ({ code: 0, stdout: JSON.stringify(value) });
  const process_info = {
    shell_pid: SHELL.pid,
    foreground_process_group_id: processes[0].pid,
    foreground_processes: processes,
  };
  const panes = [{ pane_id: "w1:p9", tab_id: "w1:t9" }, {
    pane_id: "w1:p1",
    tab_id: "w1:t1",
    ...pane,
  }];
  tools.overrides = {
    "herdr tab list": answer({ result: { tabs: [{ tab_id: "w1:t1", label: "Lead" }] } }),
    "herdr pane list": answer({ result: { panes } }),
    "herdr pane process-info": answer({ result: { process_info } }),
    "opencode api get /api/session?": answer({ data: [{ id: "ses_old", agent: "sheepdog/lead" }] }),
    "opencode api get /api/session/ses_shown": answer({ data: { id: "ses_shown", agent } }),
  };
  return tools;
}

function started(tools: FakeTools): boolean {
  return tools.calls.some((c) => c.startsWith("herdr agent start"));
}

const PLACE = { workspace_id: "w1", lead_pane_id: "w1:p1" };
const SHOWN = { agent: "opencode", agent_session: { value: "ses_shown" } };
const OPENCODE = [{ pid: 20, name: "opencode" }];

Deno.test("openLead() leaves the start to the caller when it runs in the Lead tab itself", async () => {
  const tools = leadTab({ processes: [{ pid: Deno.pid, name: "deno" }] });
  assertEquals(await openLead(PROJECT, tools), {
    ...PLACE,
    lead_session_id: "ses_old",
    lead: "resumed",
    here: true,
  });
  assertEquals(started(tools), false);
});

Deno.test("openLead() starts the Lead in an idle Lead tab", async () => {
  const tools = leadTab({});
  assertEquals(await openLead(PROJECT, tools), {
    ...PLACE,
    lead_session_id: "ses_old",
    lead: "resumed",
    here: false,
  });
  assertEquals(started(tools), true);
});

Deno.test("openLead() reuses an OpenCode started by hand if it shows a Lead chat", async () => {
  const tools = leadTab({ processes: OPENCODE, pane: SHOWN });
  assertEquals(await openLead(PROJECT, tools), {
    ...PLACE,
    lead_session_id: "ses_shown",
    lead: "running",
    here: false,
  });
  assertEquals(started(tools), false);
});

Deno.test("openLead() refuses a Lead tab with another agent's chat, no chat or another program", async () => {
  const refuses = async (tools: FakeTools, message: string) => {
    await assertRejects(() => openLead(PROJECT, tools), Error, message);
    assertEquals(started(tools), false);
  };
  await refuses(
    leadTab({ processes: OPENCODE, pane: SHOWN, agent: "build" }),
    'a chat of agent "build"',
  );
  await refuses(leadTab({ processes: OPENCODE, pane: { agent: "opencode" } }), "no Lead chat");
  await refuses(
    leadTab({ processes: [{ pid: 20, name: "nvim" }] }),
    'the Lead tab of "acme/shop" is busy with nvim',
  );
});
