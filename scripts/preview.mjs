import { spawn } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { hash, loadConfig } from "../lib/config.mjs";
import { checkoutKind } from "./git.mjs";
import { portIsFree, readHealth, url } from "./health.mjs";
import { cli, outputDirectory } from "./runtime.mjs";

function candidatePorts(config, override, kind) {
  if (override !== undefined || kind !== "worktree")
    return [override ?? config.devPort];
  const [first, last] = config.worktreePortRange;
  const size = last - first + 1;
  const offset = Number.parseInt(hash(config.root).slice(0, 8), 16) % size;
  return Array.from(
    { length: size },
    (_, index) => first + ((offset + index) % size),
  );
}

function previewPrefix(config) {
  return `preview-${hash(realpathSync.native(config.root)).slice(0, 12)}-`;
}

async function startPreview(config, port) {
  const output = outputDirectory(config);
  mkdirSync(output, { recursive: true });
  const directory = mkdtempSync(path.join(output, previewPrefix(config)));
  const log = path.join(directory, "preview.log");
  let child;
  try {
    const fd = openSync(log, "a");
    try {
      child = spawn(process.execPath, [cli, "dev"], {
        cwd: config.root,
        detached: true,
        windowsHide: true,
        stdio: ["ignore", fd, fd],
        env: {
          ...process.env,
          LEAFBOOK_PORT: String(port),
          LEAFBOOK_DAEMON: "0",
          LEAFBOOK_OUTPUT_DIR: directory,
          LEAFBOOK_PREVIEW_STOP_FILE: path.join(directory, "stop"),
        },
      });
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    if (!child) rmSync(directory, { recursive: true, force: true });
    throw error;
  }
  let spawnError;
  child.on("error", (error) => {
    spawnError = error;
  });
  child.unref();
  writeFileSync(path.join(directory, "pid"), String(child.pid ?? 0));

  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const state = await readHealth(config, port);
    if (state && !state.daemon) {
      console.log(url(port));
      return;
    }
    if (spawnError || child.exitCode !== null || child.signalCode !== null)
      break;
    await sleep(500);
  }
  if (child.exitCode === null && child.signalCode === null && child.pid)
    child.kill();
  throw new Error(`Preview did not start. See ${log}`);
}

function previewExited(directory) {
  try {
    const value = readFileSync(path.join(directory, "pid"), "utf8");
    if (!/^\d+$/.test(value)) return false;
    const pid = Number(value);
    if (pid === 0) return true;
    process.kill(pid, 0);
    return false;
  } catch (error) {
    if (error.code === "ESRCH") return true;
    if (error.code === "ENOENT" || error.code === "EPERM") return false;
    throw error;
  }
}

export async function stopPreview(config) {
  const output = outputDirectory(config);
  let entries;
  try {
    entries = readdirSync(output, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  const directories = entries
    .filter(
      (entry) =>
        entry.isDirectory() && entry.name.startsWith(previewPrefix(config)),
    )
    .map((entry) => path.join(output, entry.name));
  for (const directory of directories) {
    try {
      writeFileSync(path.join(directory, "stop"), "");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  const deadline = Date.now() + 60_000;
  for (const directory of directories) {
    while (existsSync(directory) && !previewExited(directory)) {
      if (Date.now() >= deadline)
        throw new Error(
          `Preview did not stop. See ${path.join(directory, "preview.log")}`,
        );
      await sleep(100);
    }
    rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
  }

  // Older previews have a port log but no shutdown marker or process record.
  for (const entry of entries) {
    const match = /^preview-(\d{1,5})\.log$/.exec(entry.name);
    const port = Number(match?.[1]);
    if (!entry.isFile() || !(port > 0 && port <= 65535)) continue;
    const state = await readHealth(loadConfig(config.root), port);
    if (state && !state.daemon) {
      throw new Error(
        `A legacy preview is running on port ${port}. Stop that preview first.`,
      );
    }
  }
}

export async function preview(config, override) {
  const kind = checkoutKind(config.root);
  const daemonPort = override ?? config.daemonPort;
  if (kind !== "worktree" && (await readHealth(config, daemonPort))?.daemon) {
    console.log(url(daemonPort));
    return;
  }

  const ports = candidatePorts(config, override, kind);
  // Check for existing previews first, even if a preferred port has freed up.
  for (let index = 0; index < ports.length; index += 16) {
    const batch = ports.slice(index, index + 16);
    const states = await Promise.all(
      batch.map((port) => readHealth(config, port)),
    );
    const existing = states.findIndex((state) => state && !state.daemon);
    if (existing !== -1) {
      console.log(url(batch[existing]));
      return;
    }
  }
  for (const port of ports) {
    if (await portIsFree(port)) return startPreview(config, port);
  }
  throw new Error(
    "No preview port is free. Set LEAFBOOK_PORT or change worktreePortRange.",
  );
}
