// Helpers the fakes share: synchronous output, sleep, and files.
import fs from "node:fs";

// Synchronous writes, so output is never lost when a fake exits.
export function write(fd: number, s: string): void {
  const b = Buffer.from(s);
  for (let off = 0; off < b.length; ) {
    try {
      off += fs.writeSync(fd, b, off);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EAGAIN") throw err;
      sleep(0.01);
    }
  }
}

export function sleep(seconds: number): void {
  if (seconds > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, seconds * 1000);
}

export function appendLine(file: string, line: string): void {
  fs.appendFileSync(file, `${line}\n`);
}

export function readJson(file: string, fallback: any): any {
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : fallback;
}

// Writes <file>.reached so the test knows the call is in flight, then waits
// for <file> (at most 30 s).
export function waitForFile(file: string): void {
  fs.writeFileSync(`${file}.reached`, "");
  for (let i = 0; i < 300 && !fs.existsSync(file); i++) sleep(0.1);
}
