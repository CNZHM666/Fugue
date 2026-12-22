import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnHidden } from "../lib/spawn-hidden.mjs";

test("spawnHidden runs node directly without cmd.exe and unwraps npm .cmd shims on Windows", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fugue-spawn-hidden-"));
  try {
    const jsFile = path.join(dir, "echo.cjs");
    fs.writeFileSync(
      jsFile,
      "process.stdout.write(JSON.stringify(process.argv.slice(2)));",
      "utf8",
    );
    const cmdFile = path.join(dir, "fake-cli.cmd");
    fs.writeFileSync(
      cmdFile,
      `@ECHO off\r\n"%dp0%\\node.exe" "%dp0%\\echo.cjs" %*\r\n`,
      "utf8",
    );
    const target = process.platform === "win32" ? cmdFile : process.execPath;
    const args =
      process.platform === "win32" ? ["hello", "world"] : [jsFile, "hello", "world"];
    const out = await new Promise((resolve, reject) => {
      const child = spawnHidden(target, args, {
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d) => (stdout += d));
      child.stderr.on("data", (d) => (stderr += d));
      child.on("error", reject);
      child.on("close", (code) => {
        if (code !== 0) reject(new Error(`exit ${code}: ${stderr}`));
        else resolve(stdout);
      });
    });
    assert.deepEqual(JSON.parse(out), ["hello", "world"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
