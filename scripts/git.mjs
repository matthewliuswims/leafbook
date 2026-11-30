import { execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { isInside } from "../lib/config.mjs";
import { packageDir } from "./runtime.mjs";

function gitPath(root, option) {
  return realpathSync.native(
    execFileSync(
      "git",
      ["-C", root, "rev-parse", "--path-format=absolute", option],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      },
    ).trimEnd(),
  );
}

export function checkoutKind(root) {
  try {
    if (gitPath(root, "--show-toplevel") !== realpathSync.native(root))
      return "standalone";
    return gitPath(root, "--git-dir") === gitPath(root, "--git-common-dir")
      ? "primary"
      : "worktree";
  } catch {
    return "standalone";
  }
}

export async function removeWorktree(config, target) {
  const directory = realpathSync.native(path.resolve(target));
  const cwd = realpathSync.native(process.cwd());
  const root = realpathSync.native(config.root);
  if (
    directory === root ||
    isInside(directory, root) ||
    directory === cwd ||
    isInside(directory, cwd) ||
    checkoutKind(directory) !== "worktree" ||
    gitPath(directory, "--git-common-dir") !== gitPath(root, "--git-common-dir")
  ) {
    throw new Error(
      "Select a linked worktree in this repo from a surviving checkout.",
    );
  }
  const { stopPreview } = await import("./preview.mjs");
  await stopPreview({ root: directory });
  execFileSync("git", ["-C", root, "worktree", "remove", "--", directory], {
    stdio: "inherit",
  });
  if (existsSync(directory)) {
    throw new Error(
      `Git finished, but the worktree directory still exists at ${directory}.`,
    );
  }
}

export function worktree(config, args) {
  execFileSync(
    "bash",
    [path.join(packageDir, "scripts/new-worktree.sh"), ...args],
    {
      cwd: config.root,
      stdio: "inherit",
    },
  );
}
