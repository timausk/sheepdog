import { assertEquals, assertRejects } from "@std/assert";
import { join } from "@std/path";
import type { Project } from "./config.ts";
import {
  configPath,
  defaultDataDir,
  loadConfig,
  projectFile,
  readProjects,
  saveConfig,
  saveProject,
} from "./config.ts";
import { readWorkspaces, saveWorkspace } from "../herdr/state.ts";

Deno.test("loadConfig() reads what saveConfig() wrote via SHEEPDOG_CONFIG and allows JSONC comments", async () => {
  const dir = await Deno.makeTempDir();
  const path = join(dir, "nested", "config.jsonc");
  Deno.env.set("SHEEPDOG_CONFIG", path);
  try {
    assertEquals(configPath(), path);
    await assertRejects(() => loadConfig(), Error, "sheepdog setup");
    const config = { data_dir: join(dir, "data"), project_roots: ["/r"] };
    await saveConfig(config);
    assertEquals(await loadConfig(), config);
    await Deno.writeTextFile(
      path,
      `// hand-edited\n{"data_dir": "/d", "project_roots": [],}`,
    );
    assertEquals(await loadConfig(), { data_dir: "/d", project_roots: [] });
    await Deno.writeTextFile(path, `{"data_dir": 1}`);
    await assertRejects(() => loadConfig(), Error, "data_dir");
  } finally {
    Deno.env.delete("SHEEPDOG_CONFIG");
  }
});

Deno.test("defaultDataDir() puts sheepdog-data under the project root", () => {
  assertEquals(defaultDataDir("/r/projects"), "/r/projects/sheepdog-data");
});

Deno.test("readProjects() returns what saveProject() wrote and saveProject() refuses a file-name clash", async () => {
  const data = await Deno.makeTempDir();
  assertEquals(await readProjects(data), []);
  const p: Project = {
    id: "owner/shop/api",
    path: "/x",
    aliases: [],
    checks: "just check",
    models: { lead: "a/b", coder: "a/c", reviewer: "a/d" },
    tracker: null,
  };
  assertEquals(
    await saveProject(data, p),
    join(data, "projects", "owner_shop_api.jsonc"),
  );
  assertEquals(
    projectFile(data, "/abs/dir"),
    join(data, "projects", "abs_dir.jsonc"),
  );
  assertEquals(await readProjects(data), [p]);
  await saveProject(data, { ...p, checks: "make test" });
  assertEquals((await readProjects(data))[0].checks, "make test");
  await assertRejects(
    () => saveProject(data, { ...p, id: "owner/shop_api" }),
    Error,
    "already holds",
  );
});

Deno.test("saveWorkspace() upserts one mapping per socket and project", async () => {
  const data = await Deno.makeTempDir();
  assertEquals(await readWorkspaces(data), []);
  const m = {
    socket_path: "/s1",
    workspace_id: "w1",
    lead_pane_id: "w1:p1",
    project_id: "a",
    lead_session_id: null,
  };
  await saveWorkspace(data, m);
  await saveWorkspace(data, { ...m, socket_path: "/s2" });
  await saveWorkspace(data, {
    ...m,
    workspace_id: "w3",
    lead_pane_id: "w3:p1",
  });
  assertEquals(await readWorkspaces(data), [
    { ...m, socket_path: "/s2" },
    { ...m, workspace_id: "w3", lead_pane_id: "w3:p1" },
  ]);
});
