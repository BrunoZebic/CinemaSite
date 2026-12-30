import { spawn, type ChildProcess } from "node:child_process";
import { constants, setPriority } from "node:os";
import { existsSync } from "node:fs";
import { KinoError } from "./errors";

const running = new Set<ChildProcess>();

export function stopAllTools(): void {
  for (const child of running) {
    child.kill("SIGTERM");
  }
}

type RunOptions = { lowPriority?: boolean };

export async function run(
  command: string,
  args: string[],
  options: RunOptions = {},
): Promise<string> {
  const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
  running.add(child);
  if (options.lowPriority && child.pid) {
    try {
      setPriority(child.pid, constants.priority.PRIORITY_BELOW_NORMAL);
    } catch {
      // Only a courtesy to other programs.
    }
  }

  const stdout: Buffer[] = [];
  let stderr = "";
  child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
  child.stderr.on("data", (chunk: Buffer) => {
    stderr = (stderr + chunk.toString("utf8")).slice(-4000);
  });

  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.on("error", reject);
      child.on("close", resolve);
    });
    if (code !== 0) {
      const name = command.split("/").pop();
      throw new KinoError(
        `${name} failed: ${stderr.trim().split("\n").slice(-5).join("\n") || `exit code ${code}`}`,
      );
    }
    return Buffer.concat(stdout).toString("utf8");
  } finally {
    running.delete(child);
  }
}

export const NIX_FLAGS = ["--extra-experimental-features", "nix-command flakes"];

async function hasCommand(name: string): Promise<boolean> {
  return run("sh", ["-c", `command -v ${name}`]).then(
    () => true,
    () => false,
  );
}

export type FfmpegTools = { ffmpeg: string; ffprobe: string; source: string };

export async function findFfmpeg(): Promise<FfmpegTools> {
  if ((await hasCommand("ffmpeg")) && (await hasCommand("ffprobe"))) {
    const encoders = await run("ffmpeg", ["-v", "error", "-encoders"]);
    if (encoders.includes("libx264")) {
      return { ffmpeg: "ffmpeg", ffprobe: "ffprobe", source: "the installed ffmpeg" };
    }
  }
  if (!(await hasCommand("nix"))) {
    throw new KinoError(
      "ffmpeg with libx264 is needed. Install it, or run this on a computer with nix.",
    );
  }
  const output = await run("nix", [
    ...NIX_FLAGS,
    "shell",
    "nixpkgs#ffmpeg",
    "--command",
    "sh",
    "-c",
    "command -v ffmpeg; command -v ffprobe",
  ]);
  const [ffmpeg, ffprobe] = output.trim().split("\n");
  return { ffmpeg, ffprobe, source: "a temporary nix shell (nixpkgs#ffmpeg)" };
}

/** A headless Chromium for the playback check, or null if there is none. */
export async function findTestBrowser(): Promise<string | null> {
  if (process.env.KINO_BROWSER) {
    return process.env.KINO_BROWSER;
  }
  if (await hasCommand("nix")) {
    const output = await run("nix", [
      ...NIX_FLAGS,
      "build",
      "--no-link",
      "--print-out-paths",
      "nixpkgs#playwright-driver.components.chromium-headless-shell",
    ]).catch(() => "");
    const binary = `${output.trim()}/chrome-headless-shell-linux64/chrome-headless-shell`;
    if (output && existsSync(binary)) {
      return binary;
    }
  }
  const { chromium } = await import("@playwright/test");
  return existsSync(chromium.executablePath()) ? chromium.executablePath() : null;
}
