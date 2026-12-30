/** Checks of the CDN against a stand-in that is briefly slow or broken. */
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { describeFiles, type LocalFile } from "../../scripts/kino/bunnyStorage";
import { parseKeysText, toKeys } from "../../scripts/kino/keys";
import { checkCdnFile, createCdnReader } from "../../scripts/kino/verify";
import { startStandIns } from "./support/standIns";

let standIns: Awaited<ReturnType<typeof startStandIns>>;
let dir: string;
let file: LocalFile;

before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "kino-verify-"));
  standIns = await startStandIns();
  const localPath = path.join(dir, "seg_00000.ts");
  await writeFile(localPath, "piece");
  [file] = await describeFiles([{ remotePath: "high/seg_00000.ts", localPath }]);
  standIns.state.files.set("/screenings/x/high/seg_00000.ts", Buffer.from("piece"));
});

after(async () => {
  standIns?.close();
  await rm(dir, { recursive: true, force: true });
});

async function check(nextStatuses: number[]): Promise<number> {
  const result = toKeys(parseKeysText(standIns.keysText));
  assert.ok(result.status === "ready");
  standIns.state.cdnRequests.length = 0;
  standIns.state.cdnNextStatuses = nextStatuses;
  const cdn = createCdnReader(result.keys, "/screenings/x/master.m3u8", {
    retryDelayMs: 1,
  });
  try {
    await checkCdnFile(cdn, file, standIns.urls.site);
  } finally {
    standIns.state.cdnNextStatuses = [];
  }
  return standIns.state.cdnRequests.length;
}

test("a short lag after an upload is waited out", async () => {
  assert.equal(await check([]), 2);
  assert.equal(await check([404, 404, 503, 429]), 6);
});

test("trouble that stays is reported with its cause", async () => {
  await assert.rejects(check(Array(20).fill(404)), /does not have the uploaded file/);
  await assert.rejects(check(Array(20).fill(500)), /status 500/);
});

test("a refused link is final and not asked for again", async () => {
  await assert.rejects(check([403]), /refused a signed link/);
  assert.equal(standIns.state.cdnRequests.length, 1);
});

test("trouble during the unsigned check is not called an open door", async () => {
  await assert.rejects(check([200, ...Array(20).fill(503)]), /status 503/);
  // The stand-in still answers the first request with the file itself.
  assert.equal(standIns.state.cdnRequests[0].status, 200);
});
