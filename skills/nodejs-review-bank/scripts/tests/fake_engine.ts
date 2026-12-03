#!/usr/bin/env node
// A stand-in for podman or docker, for testing devc.sh's image and prune
// commands. Set DEVC_ENGINE to this file.
//
// State comes from $FAKE_ENGINE_DIR/state.json:
//   image       {id, digests: [...], created}, or absent when the image is missing
//   containers  {name: {state, image, commit}}
//   ps          output of `exec <name> ps ...`
//   volumes     volume names; `volume rm` removes one
// Every call is appended to $FAKE_ENGINE_DIR/calls.log.
import fs from "node:fs";
import path from "node:path";
import { appendLine, write } from "./fake_lib.ts";

const d = process.env.FAKE_ENGINE_DIR!;
const a = process.argv.slice(2);
appendLine(path.join(d, "calls.log"), JSON.stringify(a));
const p = path.join(d, "state.json");
const st = JSON.parse(fs.readFileSync(p, "utf8"));
const sub = a.slice(0, 2).join(" ");
if (sub === "image inspect") {
  const im = st.image;
  if (!im) process.exit(125);
  write(1, `sha256:${im.id}|${im.digests.map((x: string) => `${x} `).join("")}|${im.created}\n`);
} else if (sub === "container inspect") {
  const c = st.containers?.[a[2]];
  if (!c) process.exit(125);
  write(1, `${c.state}|sha256:${c.image}|${c.commit}\n`);
} else if (a[0] === "exec") {
  write(1, `${st.ps ?? ""}\n`);
} else if (sub === "volume ls") {
  write(1, `${(st.volumes ?? []).join("\n")}\n`);
} else if (sub === "volume rm") {
  st.volumes.splice(st.volumes.indexOf(a[2]), 1);
  fs.writeFileSync(p, JSON.stringify(st));
} else {
  process.exit(1);
}
