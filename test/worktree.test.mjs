import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(
  new URL("../scripts/new-worktree.sh", import.meta.url),
);
const hasBash = spawnSync("bash", ["-c", "true"]).status === 0;

// Bash on Windows accepts drive paths with forward slashes.
const forBash = (p) => p.replaceAll("\\", "/");

function writeExecutable(file, body) {
  writeFileSync(file, body);
  chmodSync(file, 0o755);
}

test(
  "worktree installs dependencies before hooks run",
  { skip: !hasBash && "bash is not available" },
  () => {
    const root = mkdtempSync(path.join(tmpdir(), "leafbook-worktree-"));
    // Keep the developer's own git config out of the fixture.
    const gitconfig = path.join(root, "gitconfig");
    writeFileSync(gitconfig, "");
    const env = {
      ...process.env,
      GIT_CONFIG_GLOBAL: gitconfig,
      GIT_CONFIG_NOSYSTEM: "1",
    };
    const git = (cwd, ...args) =>
      execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
    try {
      const origin = path.join(root, "origin.git");
      const notes = path.join(root, "notes");
      const bin = path.join(root, "bin");
      git(root, "init", "-q", "--bare", "-b", "main", origin);
      git(root, "clone", "-q", origin, notes);
      git(notes, "config", "user.name", "Test");
      git(notes, "config", "user.email", `test${"@"}example.invalid`);
      git(notes, "config", "commit.gpgsign", "false");
      git(notes, "config", "core.hooksPath", ".githooks");

      // Like a notes repo's hooks, these need the worktree's own install.
      mkdirSync(path.join(notes, ".githooks"));
      const hook =
        "#!/bin/sh\n[ -f node_modules/.installed ] || " +
        '{ echo "$0: not installed" >&2; exit 1; }\n';
      writeExecutable(path.join(notes, ".githooks/pre-commit"), hook);
      writeExecutable(path.join(notes, ".githooks/pre-push"), hook);
      writeFileSync(path.join(notes, "package.json"), "{}\n");
      writeFileSync(path.join(notes, ".gitignore"), "node_modules/\n");
      git(notes, "add", ".");
      git(notes, "commit", "-q", "--no-verify", "-m", "Start");
      git(notes, "push", "-q", "--no-verify", "origin", "HEAD:main");

      mkdirSync(bin);
      writeExecutable(
        path.join(bin, "npm"),
        "#!/bin/sh\nmkdir -p node_modules && touch node_modules/.installed\n",
      );
      writeExecutable(
        path.join(bin, "gh"),
        `#!/bin/sh\necho "$*" > "${forBash(root)}/gh-args"\n`,
      );

      const result = spawnSync(
        "bash",
        [
          "-c",
          'PATH="$(cd "$0" && pwd):$PATH" exec bash "$1" "$2"',
          forBash(bin),
          forBash(script),
          "my-task",
        ],
        {
          encoding: "utf8",
          env: { ...env, LEAFBOOK_ROOT: notes },
        },
      );
      assert.equal(result.status, 0, result.stderr);

      const wt = path.join(root, "notes-my-task");
      assert.ok(existsSync(path.join(wt, "node_modules/.installed")));
      assert.equal(
        git(origin, "log", "-1", "--format=%s", "my-task"),
        "Bootstrap worktree my-task",
      );
      assert.match(
        readFileSync(path.join(root, "gh-args"), "utf8"),
        /pr create --draft --base main --head my-task/,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
