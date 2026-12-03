#!/usr/bin/env node
// A stand-in for nodejs-contribute's devc.sh, for the bank tests. Installed as
// devc.sh in the stub NC_SCRIPTS directory.
//
// State comes from $FAKE_DEVC_DIR/state.json:
//   image   key=value fields every checkout shares (image_id, image_digests, ...)
//   slots   {checkout realpath: fields for that checkout (container_image, ...)}
//   rc      {command: exit status}
//   wait    {command: file}: write <file>.reached, then wait for <file> (30 s)
// Without state.json every call exits 1. `build` moves the checkout's container
// to image_id. Every call is appended to $FAKE_DEVC_DIR/calls.log as
// [checkout realpath, command].
import fs from "node:fs";
import path from "node:path";
import { appendLine, waitForFile, write } from "./fake_lib.ts";

const d = process.env.FAKE_DEVC_DIR!;
const cwd = fs.realpathSync(process.cwd());
const cmd = process.argv[2] ?? "";
appendLine(path.join(d, "calls.log"), JSON.stringify([cwd, cmd]));
appendLine(path.join(d, "quic.log"), `${cmd} QUIC=${process.env.QUIC ?? ""}`);
const statePath = path.join(d, "state.json");
if (!fs.existsSync(statePath)) process.exit(1);
const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
const rc: number = state.rc?.[cmd] ?? 0;
const wait = state.wait?.[cmd];
if (wait) waitForFile(wait);
state.slots ??= {};
const slot = (state.slots[cwd] ??= {});
const info: Record<string, string> = {
  image_id: "-", image_digests: "", image_created: "", container_state: "running",
  container_image: "-", image_commit: "-", busy: "no", stale_volumes: "",
  ...state.image, ...slot,
};
if (cmd === "image") {
  if (!("outdated" in slot)) {
    info.outdated = info.container_image !== "-" && info.container_image !== info.image_id ? "yes" : "no";
  }
  write(1, `${Object.entries(info).map(([k, v]) => `${k}=${v}`).join("\n")}\n`);
} else if (cmd === "build" && !rc) {
  Object.assign(slot, { container_image: info.image_id, outdated: "no", container_state: "running" });
  fs.writeFileSync(statePath, JSON.stringify(state));
} else if (cmd === "down") {
  slot.container_state = "none";
  fs.writeFileSync(statePath, JSON.stringify(state));
}
process.exit(rc);
