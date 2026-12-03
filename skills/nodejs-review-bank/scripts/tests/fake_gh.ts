#!/usr/bin/env node
// A stand-in for gh, for the bank tests. Installed as `gh` on PATH.
//
// Rules come from $FAKE_GH_DIR/rules.json, a list of objects:
//   match      substrings that must all appear in the call (arguments, plus the
//              text of any `-F query=@file` or `-f query=...`)
//   stdout     text, or any JSON value (printed as JSON)
//   stderr     text
//   rc         exit status (default 0)
//   times      how many calls the rule answers (default: unlimited)
//   wait_file  block until this file exists (at most 30 s), after writing
//              <wait_file>.reached so the test knows the call is in flight
// The first rule that matches and has calls left answers. Every call is
// appended to $FAKE_GH_DIR/calls.log. An unmatched call exits 1.
import fs from "node:fs";
import path from "node:path";
import { appendLine, readJson, waitForFile, write } from "./fake_lib.ts";

const d = process.env.FAKE_GH_DIR!;
const args = process.argv.slice(2);
let text = args.join(" ");
for (const a of args) {
  if (a.startsWith("query=@")) text += ` ${fs.readFileSync(a.slice("query=@".length), "utf8")}`;
  else if (a.startsWith("query=")) text += ` ${a.slice("query=".length)}`;
}
appendLine(path.join(d, "calls.log"), JSON.stringify(args));

const rulesPath = path.join(d, "rules.json");
const rules: any[] = readJson(rulesPath, []);
const r = rules.find((r) => r.times !== 0 && (r.match || []).every((m: string) => text.includes(m)));
if (!r) {
  write(2, `fake gh: no rule for: ${text.slice(0, 300)}\n`);
  process.exit(1);
}
if ("times" in r) {
  r.times -= 1;
  fs.writeFileSync(rulesPath, JSON.stringify(rules));
}
if (r.wait_file) waitForFile(r.wait_file);
const out = r.stdout ?? "";
write(1, typeof out === "string" ? out : JSON.stringify(out));
write(2, r.stderr ?? "");
process.exit(r.rc ?? 0);
