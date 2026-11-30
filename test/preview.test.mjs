import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  rmdirSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { hash, loadConfig } from "../lib/config.mjs";
import { identity } from "../scripts/health.mjs";
import { stopPreview } from "../scripts/preview.mjs";

const cli = fileURLToPath(new URL("../bin/leafbook.mjs", import.meta.url));

test("preview stop cleans its runtime before Git removes the worktree", async () => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  const root = mkdtempSync(path.join(tmpdir(), "leafbook-preview-test-"));
  const primary = path.join(root, "notes");
  const worktree = path.join(root, "linked notes");
  const output = path.join(worktree, ".leafbook");
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !name.startsWith("LEAFBOOK_"),
    ),
  );
  const git = (cwd, ...args) =>
    execFileSync("git", args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
  const leafbook = (cwd, ...args) =>
    execFileSync(process.execPath, [cli, ...args], {
      cwd,
      env,
      encoding: "utf8",
      timeout: 70_000,
    });
  try {
    git(root, "init", "--quiet", "--initial-branch=main", primary);
    writeFileSync(path.join(primary, ".gitignore"), ".leafbook/\n");
    git(primary, "add", ".gitignore");
    git(
      primary,
      "-c",
      "user.name=Test",
      "-c",
      `user.email=test${"@"}example.invalid`,
      "-c",
      "commit.gpgsign=false",
      "commit",
      "--quiet",
      "--no-verify",
      "-m",
      "Start",
    );
    git(primary, "worktree", "add", "--quiet", "--detach", worktree);
    // An explicit port also exercises stopping a preview outside the default range.
    env.LEAFBOOK_PORT = String(port);
    assert.equal(
      leafbook(worktree, "preview").trim(),
      `http://127.0.0.1:${port}`,
    );
    delete env.LEAFBOOK_PORT;
    const [session] = readdirSync(output);
    const pid = Number(readFileSync(path.join(output, session, "pid"), "utf8"));
    assert.ok(pid > 0);
    assert.ok(
      readdirSync(path.join(output, session)).some((name) =>
        name.startsWith("dev-"),
      ),
    );

    // A different checkout using the same output directory owns its own files.
    const unrelated = path.join(
      output,
      `preview-${hash(realpathSync.native(primary)).slice(0, 12)}-other`,
    );
    mkdirSync(unrelated);
    leafbook(worktree, "preview", "stop");
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
    assert.deepEqual(readdirSync(output), [path.basename(unrelated)]);
    rmdirSync(unrelated);
    leafbook(worktree, "preview", "stop");

    let checkout = identity(loadConfig(worktree));
    const legacy = createServer((_request, response) => {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ leafbook: checkout, daemon: false }));
    });
    await new Promise((resolve) => legacy.listen(port, "127.0.0.1", resolve));
    const log = path.join(output, `preview-${port}.log`);
    writeFileSync(log, "");
    try {
      await assert.rejects(
        stopPreview({ root: worktree }),
        /A legacy preview is running on port/,
      );
      checkout = identity(loadConfig(primary));
      await stopPreview({ root: worktree });
    } finally {
      await new Promise((resolve) => legacy.close(resolve));
      rmSync(log);
    }

    env.LEAFBOOK_PORT = String(port);
    leafbook(worktree, "preview");
    delete env.LEAFBOOK_PORT;
    writeFileSync(path.join(worktree, "keep.md"), "Unsaved notes");
    assert.throws(() => leafbook(primary, "worktree", "remove", worktree));
    assert.equal(
      readFileSync(path.join(worktree, "keep.md"), "utf8"),
      "Unsaved notes",
    );
    assert.deepEqual(readdirSync(output), []);
    rmSync(path.join(worktree, "keep.md"));
    env.LEAFBOOK_PORT = String(port);
    leafbook(worktree, "preview");
    delete env.LEAFBOOK_PORT;
    leafbook(primary, "worktree", "remove", path.relative(primary, worktree));
    assert.equal(existsSync(worktree), false);
  } finally {
    if (existsSync(worktree)) leafbook(worktree, "preview", "stop");
    rmSync(root, { recursive: true, force: true });
  }
});
