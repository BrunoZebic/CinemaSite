import assert from "node:assert/strict";
import test from "node:test";
import {
  buildAuthKeySet,
  redactText,
  redactUnknown,
  redactUrl,
  stripAuthParams,
} from "../../../scripts/hls/redact";

test("redactUrl masks known auth query params and preserves others", () => {
  const authKeys = buildAuthKeySet(null);
  const redacted = redactUrl(
    "https://cinema-cdn.b-cdn.net/screenings/demo/master.m3u8?token=abc&expires=123&token_path=%2Fscreenings%2Fdemo%2F&foo=bar",
    authKeys,
  );

  assert.match(redacted, /token=REDACTED/);
  assert.match(redacted, /expires=REDACTED/);
  assert.match(redacted, /token_path=REDACTED/);
  assert.match(redacted, /foo=bar/);
  assert.doesNotMatch(redacted, /token=abc/);
});

test("redactText redacts URLs embedded in plain text messages", () => {
  const authKeys = buildAuthKeySet(null);
  const redacted = redactText(
    "Failed URL https://example.com/master.m3u8?token=my-token&expires=9999",
    authKeys,
  );

  assert.match(redacted, /token=REDACTED/);
  assert.match(redacted, /expires=REDACTED/);
  assert.doesNotMatch(redacted, /my-token/);
});

test("redactUnknown recursively redacts nested diagnostics payloads", () => {
  const authKeys = buildAuthKeySet("custom_auth");
  const payload = {
    mediaResponses: [
      {
        url: "https://example.com/seg.ts?token=a&custom_auth=b&other=ok",
      },
    ],
    requestFailures: {
      lastUrl:
        "https://example.com/master.m3u8?bcdn_token=signed&expires=1234&token_path=%2Fx%2F",
    },
    note: "See https://example.com/path?token=plain-text",
  };

  const redacted = redactUnknown(payload, authKeys) as {
    mediaResponses: Array<{ url: string }>;
    requestFailures: { lastUrl: string };
    note: string;
  };

  assert.match(redacted.mediaResponses[0].url, /token=REDACTED/);
  assert.match(redacted.mediaResponses[0].url, /custom_auth=REDACTED/);
  assert.match(redacted.mediaResponses[0].url, /other=ok/);
  assert.match(redacted.requestFailures.lastUrl, /bcdn_token=REDACTED/);
  assert.match(redacted.requestFailures.lastUrl, /expires=REDACTED/);
  assert.match(redacted.requestFailures.lastUrl, /token_path=REDACTED/);
  assert.match(redacted.note, /token=REDACTED/);
});

test("a signature in the path is masked in links, text and encoded links", () => {
  const authKeys = buildAuthKeySet(null);
  const signature =
    "bcdn_token=HS256-s3cr_et-&token_path=%2Fscreenings%2Fdemo%2F&expires=1800000000";
  const link = `https://zone.b-cdn.net/${signature}/screenings/demo/high/seg_00000.ts`;

  assert.equal(
    redactUrl(link, authKeys),
    "https://zone.b-cdn.net/bcdn_token=REDACTED/screenings/demo/high/seg_00000.ts",
  );
  assert.equal(
    stripAuthParams(link, authKeys),
    "https://zone.b-cdn.net/screenings/demo/high/seg_00000.ts",
  );
  for (const text of [
    `GET ${link} failed`,
    `GET /${signature}/screenings/demo/master.m3u8 failed`,
    `http://localhost:4173/player.html?src=${encodeURIComponent(link)}&auth_keys=`,
    `src=${encodeURIComponent(encodeURIComponent(link))}`,
  ]) {
    const redacted = redactText(text, authKeys);
    assert.doesNotMatch(redacted, /s3cr_et|1800000000/);
    assert.match(redacted, /REDACTED/);
  }
});
