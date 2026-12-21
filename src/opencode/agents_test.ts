import { assertEquals } from "@std/assert";
import { join } from "@std/path";
import { ensureAgentsLinked } from "./agents.ts";

async function tempAgents(): Promise<{ agentsDir: string; configHome: string; path: string }> {
  const tmp = await Deno.makeTempDir();
  const agentsDir = join(tmp, "agents");
  await Deno.mkdir(agentsDir);
  const configHome = join(tmp, "config");
  return {
    agentsDir,
    configHome,
    path: join(configHome, "opencode", "agents", "sheepdog"),
  };
}

Deno.test("ensureAgentsLinked() creates the link, then reports it already linked", async () => {
  const { agentsDir, configHome, path } = await tempAgents();

  assertEquals(await ensureAgentsLinked({ agentsDir, configHome }), {
    action: "created",
    path,
  });
  assertEquals(await Deno.realPath(path), await Deno.realPath(agentsDir));
  assertEquals(await ensureAgentsLinked({ agentsDir, configHome }), {
    action: "ok",
    path,
  });
});

Deno.test("ensureAgentsLinked() reports a clash and leaves any file or link alone", async () => {
  const { agentsDir, configHome, path } = await tempAgents();
  const agentsPath = join(configHome, "opencode", "agents");
  await Deno.mkdir(agentsPath, { recursive: true });

  await Deno.writeTextFile(path, "mine");
  assertEquals((await ensureAgentsLinked({ agentsDir, configHome })).action, "clash");
  assertEquals(await Deno.readTextFile(path), "mine");

  await Deno.remove(path);
  const elsewhere = await Deno.makeTempDir();
  await Deno.symlink(elsewhere, path);
  const link = await ensureAgentsLinked({ agentsDir, configHome });
  assertEquals(link.action, "clash");
  assertEquals(await Deno.realPath(path), await Deno.realPath(elsewhere));

  await Deno.remove(path);
  await Deno.symlink(join(elsewhere, "gone"), path);
  const dangling = await ensureAgentsLinked({ agentsDir, configHome });
  assertEquals(dangling.action, "clash");
  assertEquals(
    dangling.action === "clash" && dangling.reason,
    `"${path}" points to missing ${join(elsewhere, "gone")}`,
  );
  assertEquals(await Deno.readLink(path), join(elsewhere, "gone"));
});
