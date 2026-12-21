import { assertEquals } from "@std/assert";
import { join } from "@std/path";
import { taskDir } from "./task.ts";
import { outcomeForWorkerSignal, parseVerdict, verifyCompletion } from "./verify.ts";

Deno.test("parseVerdict() reads the last non-empty line as done, a review verdict or blocked", () => {
  assertEquals(parseVerdict("work\nverdict: done\n\n"), { outcome: "done" });
  assertEquals(parseVerdict("verdict: approve\n"), { outcome: "done" });
  assertEquals(parseVerdict("findings\nverdict: changes"), { outcome: "done" });
  assertEquals(parseVerdict("verdict: blocked need the API key"), {
    outcome: "blocked",
    reason: "need the API key",
  });
  assertEquals(parseVerdict(null), {
    outcome: null,
    reason: "missing impl.md",
  });
  assertEquals(parseVerdict(null, "review-2.md"), {
    outcome: null,
    reason: "missing review-2.md",
  });
  assertEquals(parseVerdict("verdict: done\nthen more work").outcome, null);
  assertEquals(parseVerdict("verdict: blocked  \n"), {
    outcome: "blocked",
    reason: "no reason given",
  });
  assertEquals(parseVerdict("verdict: blockedx").outcome, null);
  assertEquals(parseVerdict("verdict: approved").outcome, null);
  assertEquals(parseVerdict("").outcome, null);
});

Deno.test("outcomeForWorkerSignal() never completes blocked, dead or unverified workers", async () => {
  const dir = await Deno.makeTempDir();
  const home = Deno.env.get("HOME")!;
  Deno.env.set("HOME", dir);
  try {
    const coder = { id: "T-20261219-1455-coder", state: "coding" as const, round: 1 };
    await Deno.mkdir(taskDir(coder.id), { recursive: true });
    const impl = join(taskDir(coder.id), "impl.md");
    assertEquals((await verifyCompletion(coder)).outcome, null);
    assertEquals(await outcomeForWorkerSignal(coder, "settled"), null);

    await Deno.writeTextFile(impl, "verdict: blocked missing key\n");
    assertEquals(await outcomeForWorkerSignal(coder, "settled"), "blocked");

    await Deno.writeTextFile(impl, "verdict: done\n");
    assertEquals(await outcomeForWorkerSignal(coder, "settled"), "complete");
    assertEquals(await outcomeForWorkerSignal(coder, "blocked"), "blocked");
    assertEquals(await outcomeForWorkerSignal(coder, "dead"), "blocked");
  } finally {
    Deno.env.set("HOME", home);
  }
});

Deno.test("outcomeForWorkerSignal() completes a Reviewer only on its round's review file", async () => {
  const dir = await Deno.makeTempDir();
  const home = Deno.env.get("HOME")!;
  Deno.env.set("HOME", dir);
  try {
    const reviewer = { id: "T-20261219-1455-coder", state: "review" as const, round: 2 };
    await Deno.mkdir(taskDir(reviewer.id), { recursive: true });
    const file = join(taskDir(reviewer.id), "review-2.md");

    await Deno.writeTextFile(join(taskDir(reviewer.id), "impl.md"), "verdict: done\n");
    assertEquals(await outcomeForWorkerSignal(reviewer, "settled"), null);

    await Deno.writeTextFile(file, "one finding\nverdict: changes\n");
    assertEquals(await outcomeForWorkerSignal(reviewer, "settled"), "complete");

    await Deno.writeTextFile(file, "verdict: approve\n");
    assertEquals(await outcomeForWorkerSignal(reviewer, "settled"), "complete");

    await Deno.writeTextFile(file, "still writing…\n");
    assertEquals(await outcomeForWorkerSignal(reviewer, "settled"), null);
  } finally {
    Deno.env.set("HOME", home);
  }
});
