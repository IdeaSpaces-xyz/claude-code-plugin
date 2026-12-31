/**
 * SessionStart hook — surfaces local Content awareness at session start.
 *
 * Assembles the protocol's structured Content manifest in-process and renders
 * its head — position, Now, tree, agent context, skills — then the habitat's
 * own line naming the convention the Space's Agreement declares (an agent is
 * inhabited, a knowledge space is oriented in, anything else is shown as
 * declared) and how Notes are read so the Map sees them, followed by the
 * protocol's one Content-tail composition: local State (branch, upstream,
 * working tree, captures awaiting commit), since-last-session activity,
 * stale-doc drift, missing direction, and the open Change line last. The same
 * composer renders the CLI's `status` and Pi's post-breakpoint register, so
 * the three surfaces cannot order the tail differently. Claude Code exposes no
 * breakpoint-placement primitive, so head and tail ship as one deterministic
 * SessionStart render, kept under Claude Code's inline limit (inline-budget.ts)
 * so it is never reduced to a preview. The hook then advances the local seen
 * ref for the next session; that ref write stays surface-owned.
 *
 * The session-id bridge and persisted open-Change record are Claude-harness
 * state, not Content awareness. Outside an ideaspace the hook emits only an
 * open Change when present.
 *
 * Hooks must never block session start — errors go to stderr and exit 0.
 * Bundled with `npm run build:hook`; the committed dist artifact ships pre-built.
 */

import { renderAgentSurfaceLine } from "./agent-surface-line.js";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { homedir } from "node:os";
import {
  assembleContentAwareness,
  renderContentAwareness,
  renderContentTail,
  stagedIdeaspacePaths,
  SEEN_REF,
  type ContentState,
} from "@ideaspaces/protocol";
import { changeCachePath, sessionIdCachePath } from "./session-path.js";
import { parseChangeRecord, renderChangeLine } from "./change-line.js";
import { renderKindLine } from "./kind-line.js";
import { INLINE_BUDGET, fitToBudget, joinParts, renderDemotedLine, summarizeContract } from "./inline-budget.js";
import { READING_LINE } from "./reading-line.js";
import { readStdin } from "./stdin.js";
import { renderArrivalLine } from "./arrival-line.js";
import { recordClaudeRun } from "./agent-run.js";

/**
 * Bridge the Claude Code session id to the MCP server. The server can't read it
 * from the MCP protocol (only CLAUDE_PROJECT_DIR is set on it), but this hook
 * receives `session_id` on stdin — so persist it in the shared user-level cache.
 * Best-effort: failure never blocks session start.
 */
function captureSessionId(raw: string): { sessionId?: string; projectDir: string } {
  const fallbackDir = process.env.CLAUDE_PROJECT_DIR?.trim() || process.cwd();
  if (!raw.trim()) return { projectDir: fallbackDir };
  let input: { session_id?: unknown; cwd?: unknown };
  try {
    input = JSON.parse(raw);
  } catch {
    return { projectDir: fallbackDir };
  }
  const projectDir =
    process.env.CLAUDE_PROJECT_DIR?.trim() ||
    (typeof input.cwd === "string" && input.cwd ? input.cwd : process.cwd());
  const sessionId = input.session_id;
  if (typeof sessionId !== "string" || !sessionId) return { projectDir };
  try {
    const file = sessionIdCachePath(homedir(), projectDir);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, sessionId + "\n");
  } catch {
    // Never block session start on a failed write.
  }
  return { sessionId, projectDir };
}

/**
 * Render the persisted open Change into session context. Display-only: arming
 * stays in the MCP server. Session-scoped, so it can surface outside an
 * ideaspace and independently of Content awareness failures.
 */
function changeLine(sessionId: string | undefined, projectDir: string): string | undefined {
  try {
    const raw = readFileSync(changeCachePath(homedir(), projectDir), "utf-8");
    const rec = parseChangeRecord(raw);
    return rec ? renderChangeLine(rec, sessionId, Date.now()) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The environment for that mark: from Git 2.54 a setting can name a step too, and here each is off by its name, after
 * the settings the caller already has. 2.54 has only the names; later ones also have the events given beside it.
 * They are picked by our own pattern: a search by Git goes by the language it runs in, and there it passes over a name
 * it can't read. Nothing where they can't all be read, and then there is no mark.
 */
function namedStepsOff(repoRoot: string): NodeJS.ProcessEnv | undefined {
  const env = { ...process.env };
  const found = spawnSync("git", ["-C", repoRoot, "config", "-z", "--list", "--name-only"], { encoding: "utf-8", timeout: 5_000, maxBuffer: 16 * 1024 * 1024 });
  if (found.status !== 0) return undefined;
  const names = new Set(found.stdout.split("\0").filter((key) => /^hook\..*\.(command|event)$/s.test(key)).map((key) => key.slice("hook.".length, key.lastIndexOf("."))));
  let count = /^\d+$/.test(env.GIT_CONFIG_COUNT ?? "") ? Number(env.GIT_CONFIG_COUNT) : 0;
  for (const name of names) {
    env[`GIT_CONFIG_KEY_${count}`] = `hook.${name}.enabled`;
    env[`GIT_CONFIG_VALUE_${count}`] = "false";
    count += 1;
  }
  if (count) env.GIT_CONFIG_COUNT = String(count);
  return env;
}

const MARK_SETTINGS = [
  "-c", "core.hooksPath=/dev/null", "-c", "hook.post-index-change.enabled=false", "-c", "hook.reference-transaction.enabled=false",
];

/**
 * Advance the previous-session baseline after rendering the current diff. The
 * mark is the plugin's own, not the person's commit, so it runs none of the
 * folder's steps.
 */
function markSeen(repoRoot: string, headSha: string): void {
  try {
    const env = namedStepsOff(repoRoot);
    if (env) spawnSync("git", ["-C", repoRoot, ...MARK_SETTINGS, "update-ref", SEEN_REF, headSha], { env, encoding: "utf-8" });
  } catch {
    // Best-effort lifecycle state; never block session start.
  }
}

async function main(): Promise<void> {
  // Session state is independent of whether an ideaspace resolves here.
  const { sessionId, projectDir } = captureSessionId(await readStdin());
  const openChange = changeLine(sessionId, projectDir);

  try {
    // Awareness renders at the resolved project dir, not the spawn cwd — the
    // harness may launch hooks from elsewhere (CLAUDE_PROJECT_DIR is the
    // contract; input.cwd and process.cwd() are fallbacks, in that order).
    let manifest = await assembleContentAwareness({ position: projectDir });
    // Protocol selection is neutral; the Claude habitat follows the shared
    // Agreement → Foundation → floor policy.
    if (manifest?.status === "contract_choice_required") {
      manifest = await assembleContentAwareness({
        position: projectDir,
        contractSource: "agreement",
      });
    }
    // The protocol's floor is useful to explicit readers, but this hook keeps
    // its established boundary: no automatic injection outside an ideaspace.
    if (manifest?.status === "ok" && manifest.contractSource === null) {
      manifest = null;
    }
    if (manifest && manifest.status === "ok") {
      // Run beside local rendering/staged-path work, with a hard 100ms total
      // budget. Network latency must not consume the SessionStart allowance.
      const arrivalLine = renderArrivalLine().catch(() => undefined);
      const surfaceLine = renderAgentSurfaceLine(
        process.env.CLAUDE_PLUGIN_ROOT || dirname(dirname(fileURLToPath(import.meta.url))),
      ).catch(() => "");
      const head = renderContentAwareness(manifest, { placement: "head" });
      // State reuses the Git facts the manifest already read — one more read,
      // the staged captures, not a second status walk. Outside a repository
      // there is no State and no compact Git line either.
      const state: ContentState | null =
        manifest.position.repoRoot && manifest.git
          ? {
              placement: "tail",
              git: manifest.git,
              captures: await stagedIdeaspacePaths(manifest.position.repoRoot),
            }
          : null;
      const tail = renderContentTail(manifest, { state, change: openChange });
      // The habitat's lines between head and tail: which convention the Space
      // declares, what that means in Claude Code, and how Notes are read here.
      const kind = renderKindLine(manifest) ?? "";
      const [arrival, surface] = await Promise.all([arrivalLine, surfaceLine]);
      const join = joinParts;
      const rest = join(kind, READING_LINE, surface, arrival ?? "", tail);
      let text = join(head, rest);
      // Over the inline limit the harness would show a 2 KB preview: bodies
      // fall to summaries with a pointer before anything is cut, and a cut
      // takes from the head, never the tail.
      if (text.length > INLINE_BUDGET) {
        const slim = summarizeContract(manifest);
        const slimHead = slim.demoted.length
          ? join(
              renderContentAwareness(slim.manifest, { placement: "head" }),
              renderDemotedLine(slim.demoted, projectDir),
            )
          : head;
        text = fitToBudget(slimHead, rest);
      }
      if (text) process.stdout.write(text + "\n");

      // Read-before-write ordering is load-bearing: this session rendered the
      // previous baseline; only now may it become the next session's baseline.
      // A slow CLI must not delay or skip this local ref update.
      if (manifest.position.repoRoot && manifest.git?.headSha) {
        markSeen(manifest.position.repoRoot, manifest.git.headSha);
      }
      if (sessionId) recordClaudeRun(sessionId, projectDir, ["--status", "running"]);
      return;
    }
    if (manifest) {
      // A diagnostic (invalid contract, unavailable source): render it as before.
      const text = renderContentAwareness(manifest);
      if (text.trim()) process.stdout.write(text + "\n");
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`awareness-hook: awareness failed: ${message}\n`);
  }

  // No Content manifest rendered the Change line: it still surfaces alone.
  if (openChange) process.stdout.write(openChange + "\n");
}

main().catch((err: unknown) => {
  // Hooks must not block session start. Log to stderr and exit 0.
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`awareness-hook: ${message}\n`);
});
