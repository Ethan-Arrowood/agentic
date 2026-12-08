// Profiles (full or lean) and the lean flow's `next`.
import os from "node:os";
import {
  BANK_TARGET, type BankConfig, CONFIG_FILE, PROFILE, PROFILES, SESSION_LIMIT, SLOT_LIMIT,
} from "./config.ts";
import { present } from "./commands.ts";
import { entries } from "./entry.ts";
import { plan } from "./queue.ts";
import { tickCmd } from "./tick.ts";
import { BankError, die, print, readText, run, writeAtomic } from "./util.ts";

// Below either, lean is the suggestion: a full bank builds in two slots and
// runs several sessions at once.
const FULL_MIN_CPUS = 8;
const FULL_MIN_MEMORY_GB = 16;

type Machine = { cpus: number; memoryGb: number; engine: string | null };

// CPUs, memory, and a container engine (podman or docker). BANK_MACHINE
// ("cpus,memory_gb,engine", engine - for none) stands in, for tests.
function machine(): Machine {
  const fake = process.env.BANK_MACHINE?.split(",");
  if (fake) return { cpus: Number(fake[0]), memoryGb: Number(fake[1]), engine: fake[2] === "-" ? null : fake[2] };
  const engine = ["podman", "docker"].find((e) => run(["zsh", "-c", `command -v ${e}`]).status === 0) ?? null;
  return { cpus: os.cpus().length, memoryGb: Math.round(os.totalmem() / 2 ** 30), engine };
}

// What this machine suggests, and why. Only a suggestion: the profile
// changes only through `profile <name>`.
function suggestion(m: Machine): [string, number | null, string] {
  const why = `${m.cpus} CPUs, ${m.memoryGb} GB, ${m.engine ?? "no container engine"}`;
  if (!m.engine) return ["lean", 0, `${why}: no slots without a container engine`];
  if (m.cpus < FULL_MIN_CPUS || m.memoryGb < FULL_MIN_MEMORY_GB) {
    return ["lean", 1, `${why}: under ${FULL_MIN_CPUS} CPUs or ${FULL_MIN_MEMORY_GB} GB`];
  }
  return ["full", null, why];
}

function readConfigFile(): BankConfig {
  try {
    return JSON.parse(readText(CONFIG_FILE)) as BankConfig;
  } catch {
    return {};
  }
}

// bank.ts profile [full|lean] [--slots N]: show the profile and the
// suggestion, or set it. Settings take effect on the next command.
export function profileCmd(args: string[]): void {
  const i = args.indexOf("--slots");
  let slots: number | null = null;
  if (i >= 0) {
    const v = args[i + 1] ?? die("--slots needs a value", 2);
    if (!/^[01]$/.test(v)) die("--slots must be 0 or 1", 2);
    slots = Number(v);
    args.splice(i, 2);
  }
  const [name] = args;
  const [sProfile, sSlots, why] = suggestion(machine());
  if (name === undefined && slots === null) {
    const source = process.env.BANK_PROFILE ? "BANK_PROFILE" : readConfigFile().profile ? CONFIG_FILE : "default";
    print(`profile: ${PROFILE} (from ${source}): target ${BANK_TARGET}, ` +
      `${SLOT_LIMIT === Infinity ? "every" : SLOT_LIMIT} slot(s), ` +
      `${SESSION_LIMIT === Infinity ? "any number of" : SESSION_LIMIT} session(s) at a time` +
      (PROFILE === "lean" ? ", moves its slot to a newer local image but never pulls, prepares on request (bank.ts next)" : ", a loop of ticks"));
    print(`suggested: ${sProfile}${sSlots === null ? "" : ` with ${sSlots} slot(s)`} (${why})`);
    return;
  }
  if (name !== undefined && !(PROFILES as readonly string[]).includes(name)) die(`profile must be full or lean, not ${name}`, 2);
  const cfg = readConfigFile();
  if (name !== undefined) cfg.profile = name;
  if (slots !== null) cfg.slots = slots;
  if (cfg.profile === "full") delete cfg.slots;
  writeAtomic(CONFIG_FILE, JSON.stringify(cfg, null, 2) + "\n");
  print(`profile: ${cfg.profile ?? "full"}${cfg.slots === undefined ? "" : ` with ${cfg.slots} slot(s)`}, ` +
    `saved to ${CONFIG_FILE}` + (process.env.BANK_PROFILE ? ` (BANK_PROFILE=${process.env.BANK_PROFILE} still overrides it)` : ""));
  if (cfg.profile !== sProfile) print(`note: this machine suggests ${sProfile} (${why})`);
}

// bank.ts next: the lean flow's one step, usable in full too. A real tick
// (refresh what's due, sync, plan), then present the top ready entry. The
// tick plans while that entry still holds its place, so after presenting
// (which frees it) it plans again: its PREPARE line is what to prepare in
// the background while the user reads.
export async function nextCmd(target: number): Promise<void> {
  const cur = entries().find((e) => e.state === "presented");
  if (cur) die(`#${cur.pr} is still presented; record its disposition first (sync, or set ${cur.pr} state=done disposition=skipped)`);
  await tickCmd(target, false, true);
  print("");
  try {
    present();
    const [next] = plan(target);
    const prepare = next.filter((l) => l.startsWith("PREPARE"));
    if (prepare.length) print(`\nprepare while you read:\n${prepare.join("\n")}`);
  } catch (err) {
    // Nothing ready yet: the tick's PREPARE lines say what to prepare.
    if (!(err instanceof BankError) || err.code !== 3) throw err;
    print(`next: ${err.message}; prepare the PREPARE line above, then run next again`);
  }
}
