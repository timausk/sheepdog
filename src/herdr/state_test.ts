import { assertEquals } from "@std/assert";
import type { WorkspaceMapping } from "./state.ts";
import {
  legacyWorkspacesFile,
  readWorkspaces,
  saveWorkspace,
  workspacesDir,
} from "./state.ts";
import { writeJson } from "../json.ts";

const M: WorkspaceMapping = {
  socket_path: "/s1",
  workspace_id: "w1",
  lead_pane_id: "w1:p1",
  project_id: "a",
  lead_session_id: null,
};

Deno.test("saveWorkspace() upserts one mapping per socket and project", async () => {
  const data = await Deno.makeTempDir();
  assertEquals(await readWorkspaces(data), []);
  await saveWorkspace(data, M);
  await saveWorkspace(data, { ...M, socket_path: "/s2" });
  await saveWorkspace(data, {
    ...M,
    workspace_id: "w3",
    lead_pane_id: "w3:p1",
  });
  assertEquals(await readWorkspaces(data), [
    { ...M, workspace_id: "w3", lead_pane_id: "w3:p1" },
    { ...M, socket_path: "/s2" },
  ]);
});

Deno.test("readWorkspaces() shows only the latest project claiming a workspace", async () => {
  const data = await Deno.makeTempDir();
  await saveWorkspace(data, { ...M, project_id: "b" }, { now: new Date(1) });
  await saveWorkspace(data, M, { now: new Date(2) });
  assertEquals(await readWorkspaces(data), [M]);
});

Deno.test("saveWorkspace() keeps exactly one claim when two projects save the same workspace at once", async () => {
  for (const [ta, tb] of [[1, 1], [1, 2], [2, 1]]) {
    const data = await Deno.makeTempDir();
    const a = { ...M, project_id: "a" }, b = { ...M, project_id: "b" };
    await Promise.all([
      saveWorkspace(data, a, { now: new Date(ta) }),
      saveWorkspace(data, b, { now: new Date(tb) }),
    ]);
    const newest = ta > tb ? a : b; // tie → higher project ID
    assertEquals(await readWorkspaces(data), [newest]);
  }
});

Deno.test("saveWorkspace() keeps every entry when many writers save at once", async () => {
  const data = await Deno.makeTempDir();
  const all = Array.from({ length: 20 }, (_, i) => ({
    ...M,
    workspace_id: `w${i}`,
    lead_pane_id: `w${i}:p1`,
    project_id: `p${String(i).padStart(2, "0")}`,
  }));
  await Promise.all(all.map((m) => saveWorkspace(data, m)));
  assertEquals(await readWorkspaces(data), all);
});

Deno.test("readWorkspaces() reads the step-2 file and saveWorkspace() migrates it without loss", async () => {
  const data = await Deno.makeTempDir();
  const old = [M, { ...M, socket_path: "/s2", lead_session_id: "ses_1" }];
  await writeJson(legacyWorkspacesFile(data), old);
  assertEquals(await readWorkspaces(data), old);

  const b = {
    ...M,
    workspace_id: "w2",
    lead_pane_id: "w2:p1",
    project_id: "b",
  };
  await Promise.all([
    saveWorkspace(data, b),
    saveWorkspace(data, { ...M, lead_session_id: "ses_2" }),
  ]);
  assertEquals(await readWorkspaces(data), [
    { ...M, lead_session_id: "ses_2" },
    b,
    old[1],
  ]);
  assertEquals(
    await Deno.stat(legacyWorkspacesFile(data)).catch(() => null),
    null,
  );
  assertEquals(
    (await Array.fromAsync(Deno.readDir(workspacesDir(data)))).length,
    3,
  );
});
