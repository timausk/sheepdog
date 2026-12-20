import { assertEquals } from "@std/assert";
import { join } from "@std/path";
import { taskDir } from "./task.ts";
import {
  outcomeForWorkerSignal,
  parseVerdict,
  verifyCompletion,
} from "./verify.ts";

Deno.test("parseVerdict() reads the last non-empty line as done or blocked", () => {
  assertEquals(parseVerdict("work\nverdict: done\n\n"), { outcome: "done" });
  assertEquals(parseVerdict("verdict: blocked need the API key"), {
    outcome: "blocked",
    reason: "need the API key",
  });
  assertEquals(parseVerdict(null), {
    outcome: null,
    reason: "missing impl.md",
  });
  assertEquals(parseVerdict("verdict: done\nthen more work").outcome, null);
  assertEquals(parseVerdict("verdict: blocked  \n"), {
    outcome: "blocked",
    reason: "no reason given",
  });
  assertEquals(parseVerdict("verdict: blockedx").outcome, null);
  assertEquals(parseVerdict("").outcome, null);
});

Deno.test("outcomeForWorkerSignal() never completes blocked, dead or unverified workers", async () => {
  const dir = await Deno.makeTempDir();
  const home = Deno.env.get("HOME")!;
  Deno.env.set("HOME", dir);
  try {
    const id = "T-20261219-1455-coder";
    await Deno.mkdir(taskDir(id), { recursive: true });
    const impl = join(taskDir(id), "impl.md");
    assertEquals((await verifyCompletion(id)).outcome, null);
    assertEquals(await outcomeForWorkerSignal(id, "settled"), null);

    await Deno.writeTextFile(impl, "verdict: blocked missing key\n");
    assertEquals(await outcomeForWorkerSignal(id, "settled"), "blocked");

    await Deno.writeTextFile(impl, "verdict: done\n");
    assertEquals(await outcomeForWorkerSignal(id, "settled"), "complete");
    assertEquals(await outcomeForWorkerSignal(id, "blocked"), "blocked");
    assertEquals(await outcomeForWorkerSignal(id, "dead"), "blocked");
  } finally {
    Deno.env.set("HOME", home);
  }
});
