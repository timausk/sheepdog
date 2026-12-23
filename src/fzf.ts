// Searchable picking with fzf. It is optional, so callers need a fallback.

/** Lets the user pick one option; `picked` is null after Esc. Returns null without a terminal or fzf. */
export async function fzf(
  question: string,
  options: string[],
): Promise<{ picked: string | null } | null> {
  if (!Deno.stdin.isTerminal()) return null;
  const child = spawnFzf(question);
  if (!child) return null;
  // Esc may close the pipe before the whole list is written.
  const written = new Blob([options.join("\n")]).stream().pipeTo(child.stdin).catch(() => {});
  const { code, stdout } = await child.output();
  await written;
  if (code === 0) return { picked: new TextDecoder().decode(stdout).trim() || null };
  if (code === 1 || code === 130) return { picked: null }; // no match, or Esc/Ctrl-C
  throw new Error(`Cannot pick with fzf: exit code ${code}`);
}

function spawnFzf(question: string): Deno.ChildProcess | null {
  try {
    return new Deno.Command("fzf", {
      args: ["--no-multi", "--height=40%", "--layout=reverse", `--prompt=${question}: `],
      stdin: "piped",
      stdout: "piped",
      stderr: "inherit", // fzf draws its list there
    }).spawn();
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return null;
    throw e;
  }
}
