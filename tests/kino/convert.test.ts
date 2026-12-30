/** The real conversion of a generated film. Plays nothing. */
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, truncate } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { parseMediaPlaylistDurations } from "../../lib/subtitles/hlsVtt";
import { convertPicture } from "../../scripts/kino/convert";
import { chooseAudio, probeFilm } from "../../scripts/kino/film";
import { findFfmpeg, run } from "../../scripts/kino/tools";

test("a finished part that was damaged since is converted again", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "kino-convert-"));
  try {
    const tools = await findFfmpeg();
    const filmPath = path.join(dir, "film.mkv");
    // 123 seconds: one full part of two minutes and a short one.
    await run(tools.ffmpeg, [
      ...["-v", "error", "-f", "lavfi", "-i", "testsrc=size=640x608:rate=25:duration=123"],
      ...["-f", "lavfi", "-i", "sine=frequency=440:duration=123"],
      ...["-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", filmPath],
    ]);
    const film = await probeFilm(tools, filmPath);
    const workDir = path.join(dir, "work");
    const lines: string[] = [];
    const convert = (stopAt?: RegExp) =>
      convertPicture({
        tools,
        film,
        audio: chooseAudio(film),
        workDir,
        say: (line) => {
          lines.push(line);
          if (stopAt?.test(line)) {
            throw new Error("stopped");
          }
        },
      });

    await assert.rejects(convert(/50 %/), /stopped/);
    // As after a power cut: marked as finished, but only half on the disk.
    const part = path.join(workDir, "parts", "0000-high.ts");
    await truncate(part, Math.floor((await stat(part)).size / 2));

    const { mediaDir, durationSec } = await convert();
    assert.equal(durationSec, 123);
    assert.match(lines.join("\n"), /part 1 is damaged/);
    for (const name of ["high", "low"]) {
      const durations = parseMediaPlaylistDurations(
        await readFile(path.join(mediaDir, name, "index.m3u8"), "utf8"),
      );
      assert.equal(durations.length, 21);
      assert.ok(Math.abs(durations.reduce((a, b) => a + b, 0) - 123) < 0.01);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
