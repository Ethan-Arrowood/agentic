// Settings from the environment, the bank's layout on disk, and fixed limits.
// Most constants take the name of the env var that sets them.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

function env(name: string, fallback: string): string {
  return process.env[name] ?? fallback;
}

function envInt(name: string, fallback: string): number {
  const v = env(name, fallback).trim();
  if (!/^[+-]?\d+$/.test(v)) throw new Error(`${name} must be a whole number, not '${v}'`);
  return Number(v);
}

function envNumber(name: string, fallback: string): number {
  const v = env(name, fallback).trim();
  const n = Number(v);
  if (v === "" || Number.isNaN(n)) throw new Error(`${name} must be a number, not '${v}'`);
  return n;
}

// A path as given, without a trailing slash, doubled slashes, or "." parts.
function cleanPath(p: string): string {
  return path.normalize(p).replace(/(.)\/+$/, "$1");
}

// Symlinks resolved, when the path exists.
function realPath(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

// This file is scripts/lib/config.ts.
const SCRIPTS = path.dirname(path.dirname(fs.realpathSync(fileURLToPath(import.meta.url))));
export const BANK_SCRIPT = path.join(SCRIPTS, "bank.ts");
// What to review and how: the hard rules, review steps, and summary format.
export const REFERENCE = path.join(path.dirname(SCRIPTS), "references", "review.md");
// The nodejs-contribute skill's scripts.
export const NC = realPath(env("NC_SCRIPTS", path.join(SCRIPTS, "../../nodejs-contribute/scripts")));

const STATE_HOME = process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local/state");
export const BANK = cleanPath(process.env.NODE_REVIEW_BANK || path.join(STATE_HOME, "nodejs-review-bank"));
export const CLONE = cleanPath(process.env.NODE_CLONE || path.join(os.homedir(), "dev/nodejs/node"));
export const PRS = path.join(BANK, "prs");
export const DOSSIER = path.join(BANK, "dossier");
export const CACHE = path.join(BANK, "cache");
export const LOCKS = path.join(BANK, "locks");
export const ARCHIVE = path.join(BANK, "archive");
// What review sessions make for a PR (run scripts, logs, probes, rebuilt
// tests), in work/<pr>/. Unlike the dossier, it outlives a rebuild and a done
// entry: only session archive --delete removes it.
export const WORK = path.join(BANK, "work");
// The working directory of every review session. Resuming one needs the same
// directory, so it is fixed, not a slot.
export const SESSIONS = path.join(BANK, "sessions");
export const BRIEFS = path.join(SCRIPTS, "briefs");

export function ensureBankDirs(): void {
  for (const d of [PRS, DOSSIER, CACHE, LOCKS, ARCHIVE, WORK, SESSIONS]) fs.mkdirSync(d, { recursive: true });
}

export const REPO = env("REPO", "nodejs/node");
const repoParts = REPO.split("/");
if (repoParts.length !== 2) throw new Error(`REPO must be OWNER/NAME, not '${REPO}'`);
export const [OWNER, NAME] = repoParts;

// The user's nodejs code teams: a PR whose bot review request lists one is
// theirs to review. Space- or comma-separated.
export const MY_TEAMS: readonly string[] = env("MY_TEAMS",
  "net http quic dgram fs streams undici web-server-frameworks web-standards wintercg").split(/[\s,]+/).filter(Boolean);
// Subsystem labels that put a PR in one of MY_TEAMS' areas, for teams the
// bot doesn't route through CODEOWNERS (or didn't until recently, so open
// PRs lack a checklist). <team>=<label>[,<label>...], joined with ";".
export const TEAM_LABELS: ReadonlyMap<string, string[]> = new Map(
  env("TEAM_LABELS", "fs=fs; undici=fetch; streams=web streams").split(";")
    .map((s) => s.trim()).filter(Boolean).map((s) => {
      const [team, labels = ""] = s.split("=", 2).map((x) => x.trim());
      const list = labels.split(",").map((l) => l.trim()).filter(Boolean);
      if (!team || !list.length) throw new Error(`TEAM_LABELS: '${s}' isn't <team>=<label>[,<label>...]`);
      return [team, list] as const;
    }));
export const SEARCH_SLEEP = envNumber("SEARCH_SLEEP", "30"); // seconds between search calls

// The profile: full (a loop of ticks, several sessions and slots, image
// upkeep) or lean (one PR prepared ahead, on request, for a small machine).
// Chosen in <bank>/config.json (bank.ts profile), and BANK_PROFILE overrides
// it. It never switches on its own.
export const CONFIG_FILE = path.join(BANK, "config.json");
export type BankConfig = { profile?: string; slots?: number };
function readConfig(): BankConfig {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8")) as BankConfig;
  } catch {
    return {};
  }
}
export const PROFILES = ["full", "lean"] as const;
const config = readConfig();
export const PROFILE = env("BANK_PROFILE", config.profile ?? "full");
if (!(PROFILES as readonly string[]).includes(PROFILE)) throw new Error(`the profile must be full or lean, not '${PROFILE}'`);
export const LEAN = PROFILE === "lean";
export const BANK_TARGET = envInt("BANK_TARGET", LEAN ? "1" : "6");
// How many slots from slots.tsv the bank uses: all of them in full, the
// first one in lean unless config.json says 0 (no container engine).
export const SLOT_LIMIT = process.env.BANK_SLOTS !== undefined ? envInt("BANK_SLOTS", "0")
  : config.slots ?? (LEAN ? 1 : Infinity);
// Review sessions running at once: one in lean.
export const SESSION_LIMIT = LEAN ? 1 : Infinity;
export const REFRESH_MINUTES = envInt("REFRESH_MINUTES", "120");
export const REFRESH_MAX_HOURS = envNumber("REFRESH_MAX_HOURS", "6");
export const REFRESH_RETRY_HOURS = envNumber("REFRESH_RETRY_HOURS", "2");
export const REFRESH_RETRY_MAX_HOURS = envNumber("REFRESH_RETRY_MAX_HOURS", "8");
export const DORMANT_HOURS = envNumber("DORMANT_HOURS", "4");
export const LEASE_MINUTES = envInt("LEASE_MINUTES", "120");
export const GH_RETRY_SLEEP = envNumber("GH_RETRY_SLEEP", "60"); // seconds
export const SCREEN_HOURS = envInt("SCREEN_HOURS", "48");
export const DEFER_DAYS = envNumber("DEFER_DAYS", "7");
export const TICK_BACKOFF_BASE_MINUTES = envNumber("TICK_BACKOFF_BASE_MINUTES", "20");
export const TICK_BACKOFF_MAX_MINUTES = envNumber("TICK_BACKOFF_MAX_MINUTES", "240");
export const TICK_GRACE_MINUTES = 2; // a cron firing a little early still counts as due
// Which lanes get metadata.txt from git node metadata: cq, all, or off.
export const BANK_METADATA = env("BANK_METADATA", "cq");
export const METADATA_TIMEOUT = 180; // seconds

export const CQ_CI_MAX_AGE_MINUTES = 30;
export const CQ_CI_PER_TICK = 5;

export const DEVC_IMAGE = env("DEVC_IMAGE", "docker.io/nodejs/devcontainer:nightly");
export const IMAGE_CHECK_MINUTES = envInt("IMAGE_CHECK_MINUTES", "60");
export const SLOT_OWNERLESS_GRACE = 60; // seconds
export const MOVE = "image-move"; // slot owner and PR while a slot moves to the new image

// Review sessions (lib/sessions.ts). SESSION_CMD is the Claude Code CLI.
export const SESSION_CMD = env("SESSION_CMD", "claude");
export const SESSION_MODEL = env("SESSION_MODEL", ""); // empty: the CLI's default
export const SESSION_TIMEOUT_MINUTES = envNumber("SESSION_TIMEOUT_MINUTES", "60");
// A re-review resumes the earlier session unless its context had grown past this.
export const SESSION_MAX_TOKENS = envInt("SESSION_MAX_TOKENS", "200000");
export const SESSION_TOOLS = env("SESSION_TOOLS", ""); // more allowed tools, comma-separated
export const CLAUDE_HOME = cleanPath(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"));

// The environment for every command the bank runs: the gh shim in bin/ comes
// first on PATH, so their gh calls are serial too. Slots always build with
// QUIC (devc.sh's QUIC=1): switching it per PR reconfigures and rebuilds.
export const ENV: NodeJS.ProcessEnv = {
  ...process.env,
  QUIC: process.env.QUIC ?? "1",
  NODE_REVIEW_BANK: BANK,
  PATH: [path.join(SCRIPTS, "bin"), process.env.PATH].filter(Boolean).join(":"),
};
