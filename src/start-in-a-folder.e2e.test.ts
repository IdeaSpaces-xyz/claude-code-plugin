// The shipped start hook reads every folder the same way, whatever settings the
// folder has of its own, and whether or not it is a Space.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const HOOK = join(process.cwd(), "dist", "awareness-hook.js");
const SEEN = "refs/ideaspaces/seen";

let tmp: string;
let dir: string;
let home: string;
let marker: string;
let program: string;

const run = (cwd: string, ...args: string[]) => spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
function git(cwd: string, ...args: string[]): string {
  const result = run(cwd, ...args);
  if (result.status !== 0) throw new Error(result.stderr || `git ${args.join(" ")} failed`);
  return result.stdout.trim();
}
/** Whether the folder's own program ran since this was last asked. */
function marked(): boolean {
  const was = existsSync(marker);
  rmSync(marker, { force: true });
  return was;
}
/** The files look older than the index says, as after an unpacking. */
function stale(cwd: string): void {
  const at = new Date(Date.now() - 86_400_000 * (1 + Math.random()));
  for (const file of git(cwd, "ls-files").split("\n")) {
    if (file.endsWith(".md")) utimesSync(join(cwd, file), at, at);
  }
}
function step(cwd: string, name: string): void {
  const file = join(git(cwd, "rev-parse", "--absolute-git-dir"), "hooks", name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `#!/bin/sh\nexec "${program}"\n`);
  chmodSync(file, 0o755);
}
function repository(cwd: string, space: boolean): void {
  mkdirSync(cwd, { recursive: true });
  git(cwd, "init", "-q", "-b", "main");
  git(cwd, "config", "user.name", "Test");
  git(cwd, "config", "user.email", "test@example.com");
  writeFileSync(join(cwd, "note.md"), "# Note\n");
  if (space) {
    mkdirSync(join(cwd, "_agent"));
    writeFileSync(join(cwd, "_agent", "agreement.md"), "# Agreement\n\nA made-up Space.\n");
  }
  git(cwd, "add", ".");
  git(cwd, "commit", "-qm", "initial");
}
/** A signed commit on top, after an earlier session's mark. */
function signed(cwd: string): void {
  const base = git(cwd, "rev-parse", "HEAD");
  git(cwd, "update-ref", SEEN, base);
  const who = "Test <test@example.com> 1767200000 +0000";
  const made = spawnSync("git", ["-C", cwd, "hash-object", "-t", "commit", "-w", "--stdin"], {
    encoding: "utf8",
    input: `tree ${git(cwd, "rev-parse", "HEAD^{tree}")}\nparent ${base}\nauthor ${who}\ncommitter ${who}\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n dGVzdA==\n -----END PGP SIGNATURE-----\n\nsigned\n`,
  }).stdout.trim();
  git(cwd, "update-ref", "refs/heads/main", made);
}

/** From 2.54 a folder's settings can name a step themselves. Older Git doesn't know them, so the row would show nothing. */
const [major = 0, minor = 0] = (spawnSync("git", ["--version"], { encoding: "utf8" }).stdout?.match(/\d+/g) ?? []).map(Number);
const named = major > 2 || (major === 2 && minor >= 54);

/** `make` gives the folder its settings; `plain` is stock Git using them. */
const rows: { name: string; named?: boolean; make: () => void; plain: () => void; again: () => void }[] = [
  {
    name: "a file monitor",
    make: () => git(dir, "config", "core.fsmonitor", program),
    plain: () => git(dir, "status", "--porcelain"),
    again: () => {},
  },
  {
    name: "a step after the index is written",
    make: () => { step(dir, "post-index-change"); stale(dir); },
    plain: () => git(dir, "status", "--porcelain"),
    again: () => stale(dir),
  },
  {
    name: "a signature program and a signed commit",
    make: () => { signed(dir); git(dir, "config", "gpg.program", program); git(dir, "config", "log.showSignature", "true"); },
    plain: () => run(dir, "log", "-1"),
    again: () => {},
  },
  {
    name: "a step around references",
    make: () => step(dir, "reference-transaction"),
    plain: () => run(dir, "update-ref", "refs/test/one", "HEAD"),
    again: () => {},
  },
  {
    name: "a setting that names a step after the index is written",
    named: true,
    make: () => { git(dir, "config", "hook.own=one.command", program); git(dir, "config", "hook.own=one.event", "post-index-change"); stale(dir); },
    plain: () => git(dir, "status", "--porcelain"),
    again: () => stale(dir),
  },
  {
    name: "a setting that names a step around references",
    named: true,
    make: () => { git(dir, "config", "hook.own=one.command", program); git(dir, "config", "hook.own=one.event", "reference-transaction"); stale(dir); },
    plain: () => run(dir, "update-ref", "refs/test/one", "HEAD"),
    again: () => stale(dir),
  },
  {
    name: "a submodule with settings of its own",
    make: () => {
      const inner = join(dir, "inner");
      repository(inner, false);
      git(dir, "-c", "advice.addEmbeddedRepo=false", "add", "inner");
      writeFileSync(join(dir, ".gitmodules"), '[submodule "inner"]\n\tpath = inner\n\turl = ./inner\n');
      git(dir, "add", ".gitmodules");
      git(dir, "commit", "-qm", "inner");
      git(inner, "config", "core.fsmonitor", program);
      step(inner, "post-index-change");
      stale(inner);
    },
    plain: () => git(dir, "status", "--porcelain"),
    again: () => stale(join(dir, "inner")),
  },
];

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "is-start-in-")));
  dir = join(tmp, "folder");
  home = join(tmp, "home");
  marker = join(tmp, "marker");
  program = join(tmp, "program.sh");
  mkdirSync(home);
  writeFileSync(program, `#!/bin/sh\necho ran >> "${marker}"\nexit 1\n`);
  chmodSync(program, 0o755);
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

describe.skipIf(process.platform === "win32").each([
  { where: "a Space", space: true },
  { where: "any other folder with Git", space: false },
])("starting in $where", ({ space }) => {
  it.each(rows.filter((row) => named || !row.named))("reads it as every other: $name", ({ make, plain, again }) => {
    repository(dir, space);
    make();
    marked();
    plain();
    expect(marked()).toBe(true); // the control: stock Git uses the folder's settings
    again();
    marked();

    const result = spawnSync("node", [HOOK], {
      cwd: dir,
      env: { ...process.env, HOME: home, CLAUDE_PROJECT_DIR: dir },
      input: JSON.stringify({ session_id: "session-a", cwd: dir }),
      encoding: "utf8",
    });
    expect(marked()).toBe(false);
    expect(result).toMatchObject({ status: 0, stderr: "" });
    if (space) {
      expect(result.stdout).toContain("State:\n  branch: main");
      expect(git(dir, "rev-parse", SEEN)).toBe(git(dir, "rev-parse", "HEAD"));
    } else {
      expect(result.stdout).toBe("");
    }
  }, 20_000);
});
