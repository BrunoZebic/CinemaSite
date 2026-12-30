import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import type { Browser, BrowserType } from "@playwright/test";
import { findTestBrowser, NIX_FLAGS, run } from "../../../scripts/kino/tools";

const GST_PACKAGES = [
  "gstreamer.out",
  "gst-plugins-base",
  "gst-plugins-good",
  "gst-plugins-bad",
  "gst-libav",
];

/** No way to any sound server or sound card, whatever the page plays. */
async function silentEnvironment(dir: string): Promise<Record<string, string>> {
  const alsaConfig = path.join(dir, "asound.conf");
  const runtimeDir = path.join(dir, "runtime");
  await mkdir(runtimeDir, { recursive: true, mode: 0o700 });
  await writeFile(
    alsaConfig,
    "pcm.!default { type null }\nctl.!default { type null }\n",
  );
  return {
    PATH: process.env.PATH ?? "",
    HOME: dir,
    XDG_RUNTIME_DIR: runtimeDir,
    ALSA_CONFIG_PATH: alsaConfig,
    PULSE_SERVER: `unix:${dir}/no-sound-server`,
    PIPEWIRE_REMOTE: `${dir}/no-sound-server`,
  };
}

async function nixBuild(...packages: string[]): Promise<string[]> {
  const output = await run("nix", [
    ...NIX_FLAGS,
    "build",
    "--no-link",
    "--print-out-paths",
    ...packages.map((name) => `nixpkgs#${name}`),
  ]);
  return output.trim().split("\n");
}

export type Engine = "webkit" | "chromium";
export type SilentBrowsers = Record<Engine, Browser>;

/**
 * WebKit plays the film with its own HLS player, like Safari. On Linux that has
 * to be switched on. Chromium uses hls.js.
 */
export async function launchSilentBrowsers(dir: string): Promise<SilentBrowsers> {
  const env = await silentEnvironment(dir);
  const webkitEnv = {
    ...env,
    WEBKIT_GST_ENABLE_HLS_SUPPORT: "1",
    // The newer playbin does not work with the HLS part of this build.
    WEBKIT_GST_USE_PLAYBIN2: "1",
    // Swallows the sound at the right speed. Other sinks distort the film's clock.
    GST_PLUGIN_FEATURE_RANK: "fakeaudiosink:MAX",
  };
  const chromiumArgs = [
    "--mute-audio",
    // Without this, the film's clock jumps when there is no sound card.
    "--disable-audio-output",
    "--autoplay-policy=no-user-gesture-required",
  ];
  const hasNix = await run("sh", ["-c", "command -v nix"]).then(
    () => true,
    () => false,
  );
  if (!hasNix) {
    const { chromium, webkit } = await import("@playwright/test");
    return {
      webkit: await webkit.launch({ env: webkitEnv }),
      chromium: await chromium.launch({ env, args: chromiumArgs }),
    };
  }

  // Playwright can only drive the WebKit of its own version.
  const [[driver], [webkitDir], gstPackages, chromiumPath] = await Promise.all([
    nixBuild("playwright-driver"),
    nixBuild("playwright-driver.components.webkit"),
    nixBuild(...GST_PACKAGES.map((name) => `gst_all_1.${name}`)),
    findTestBrowser(),
  ]);
  const playwright = createRequire(import.meta.url)(driver) as Record<
    Engine,
    BrowserType
  >;
  const pluginPath = gstPackages
    .map((dir) => path.join(dir, "lib", "gstreamer-1.0"))
    .filter((dir) => existsSync(dir))
    .join(":");
  return {
    webkit: await playwright.webkit.launch({
      executablePath: path.join(webkitDir, "pw_run.sh"),
      env: { ...webkitEnv, GST_PLUGIN_SYSTEM_PATH_1_0: pluginPath },
    }),
    chromium: await playwright.chromium.launch({
      executablePath: chromiumPath ?? undefined,
      env,
      args: chromiumArgs,
    }),
  };
}
