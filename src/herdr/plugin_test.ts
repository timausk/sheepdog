import { assertEquals, assertRejects } from "@std/assert";
import type { Runner } from "../run.ts";
import { ensurePluginLinked, PLUGIN_ID } from "./plugin.ts";

Deno.test("setup's plugin link runs once and skips the same already-linked path", async () => {
  const dir = await Deno.makeTempDir();
  const path = await Deno.realPath(dir);
  const linked: Array<{ plugin_id: string; plugin_root: string }> = [];
  const calls: string[] = [];
  const run: Runner = (cmd, args) => {
    calls.push(`${cmd} ${args.join(" ")}`);
    if (cmd !== "herdr") {
      return Promise.resolve({
        code: 1,
        stdout: "",
        stderr: "unexpected command",
      });
    }
    if (args[0] === "plugin" && args[1] === "list") {
      return Promise.resolve({
        code: 0,
        stdout: JSON.stringify({ result: { plugins: linked } }),
        stderr: "",
      });
    }
    if (args[0] === "plugin" && args[1] === "link") {
      const plugin = { plugin_id: PLUGIN_ID, plugin_root: args[2] };
      linked.push(plugin);
      return Promise.resolve({
        code: 0,
        stdout: JSON.stringify({ result: { plugin } }),
        stderr: "",
      });
    }
    return Promise.resolve({
      code: 1,
      stdout: "",
      stderr: "unexpected command",
    });
  };

  assertEquals(await ensurePluginLinked(run, { pluginDir: dir }), {
    action: "linked",
    path,
  });
  assertEquals(await ensurePluginLinked(run, { pluginDir: dir }), {
    action: "already-linked",
    path,
  });
  assertEquals(calls.filter((c) => c.includes("plugin link")).length, 1);
  assertEquals(calls.some((c) => c.includes("update")), false);
  assertEquals(linked[0]?.plugin_root, path);

  const other = await Deno.makeTempDir();
  await assertRejects(
    () => ensurePluginLinked(run, { pluginDir: other }),
    Error,
    "already linked at",
  );
});
