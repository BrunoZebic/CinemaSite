import assert from "node:assert/strict";
import test from "node:test";
import { createSignedBunnyManifestUrl } from "../../../lib/video/bunnyToken";
import { buildAuthKeySet, stripAuthParams } from "../../../scripts/hls/redact";
import { playlistAddresses } from "../../../scripts/kino/verify";
import { decideLikeBunny } from "../../kino/support/bunnyTokenRules";
import { toOldLinkForm } from "../../kino/support/standIns";

const KEY = "test-key";
const EXPIRES_SEC = 1_800_000_000;
const NOW = (EXPIRES_SEC - 600) * 1000;

const sign = (manifestPath = "/screenings/test-film/master.m3u8") =>
  createSignedBunnyManifestUrl({
    cdnBaseUrl: "https://zone.b-cdn.net/",
    manifestPath,
    tokenKey: KEY,
    expiresInSeconds: 600,
    nowUnixMs: NOW,
  });
const decide = (link: string, nowUnixMs = NOW) =>
  decideLikeBunny(link.slice("https://zone.b-cdn.net".length), KEY, nowUnixMs);

test("the link is the one Bunny's own signer makes", () => {
  // Output of nodejs/token.js in github.com/BunnyWay/BunnyCDN.TokenAuthentication
  // (November 2026) for the same film, key and time, with isDirectory and pathAllowed.
  assert.equal(
    sign(),
    "https://zone.b-cdn.net/bcdn_token=HS256-F0qss0OWPRR7BbO_DIp9NEG8wQxI_3PrcbWssE1gzpM&token_path=%2Fscreenings%2Ftest-film%2F&expires=1800000000/screenings/test-film/master.m3u8",
  );
});

test("everything a playlist names is covered, however the player asks", () => {
  const master = [
    "#EXTM3U",
    '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="Hrvatski",LANGUAGE="hr",URI="subs/index.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=6000000,SUBTITLES="subs"',
    "high/index.m3u8",
    "",
  ].join("\r\n");
  const [subtitles, picture] = playlistAddresses(sign(), master);
  const [piece] = playlistAddresses(picture, "#EXTM3U\n#EXTINF:6,\nseg_00000.ts\n");
  assert.deepEqual(
    [subtitles, picture, piece].map((link) => decide(link)).map(({ allowed, filePath }) => [allowed, filePath]),
    [
      [true, "/screenings/test-film/subs/index.m3u8"],
      [true, "/screenings/test-film/high/index.m3u8"],
      [true, "/screenings/test-film/high/seg_00000.ts"],
    ],
  );

  // The old form: the first link works, its parts have no signature.
  const old = toOldLinkForm(sign());
  assert.equal(decide(old).allowed, true);
  const [, oldPicture] = playlistAddresses(old, master);
  assert.deepEqual([decide(oldPicture).allowed, decide(oldPicture).form], [false, "none"]);
});

test("a link opens nothing but its own film, and only until it ends", () => {
  const link = sign();
  const [, signature] = link.match(/(\/bcdn_token=[^/]+)\//)!;
  const other = (filePath: string) =>
    decide(`https://zone.b-cdn.net${signature}${filePath}`).allowed;

  assert.equal(other("/screenings/test-film/low/index.m3u8"), true);
  assert.equal(other("/screenings/other/master.m3u8"), false);
  assert.equal(other("/screenings/test-film-2/master.m3u8"), false);
  assert.equal(decide(link, EXPIRES_SEC * 1000 - 1).allowed, true);
  assert.equal(decide(link, EXPIRES_SEC * 1000).allowed, false);
  assert.equal(decide(link.replace("expires=18", "expires=19")).allowed, false);
  assert.equal(decide(link.replaceAll("test-film", "other")).allowed, false);
  assert.equal(decide(stripAuthParams(link, buildAuthKeySet())).allowed, false);
});
