import { assertRejects } from "@std/assert";
import { join } from "@std/path";
import type { Project } from "./config.ts";
import { saveProject } from "./config.ts";

Deno.test("saveProject() refuses to overwrite another project with the same file name", async () => {
  Deno.env.set("SHEEPDOG_CONFIG", join(await Deno.makeTempDir(), "c.jsonc"));
  try {
    const p: Project = {
      id: "/r/owner/shop/api",
      name: "owner/shop/api",
      checks: "true",
      models: { lead: "p/m", coder: "p/m", reviewer: "p/m" },
      tracker: null,
    };
    await saveProject(p);
    await saveProject({ ...p, checks: "make test" });
    await assertRejects(
      () =>
        saveProject({ ...p, id: "/r/owner/shop_api", name: "owner/shop_api" }),
      Error,
      "already holds",
    );
  } finally {
    Deno.env.delete("SHEEPDOG_CONFIG");
  }
});
