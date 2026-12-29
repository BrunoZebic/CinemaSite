import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import {
  getStoredIdentity,
  identityForSignature,
  saveIdentity,
  type Identity,
} from "../../../lib/identity";

const SAVED: Identity = { nickname: "Row A Rita", avatarSeed: "seed-1", createdAt: 1 };

function stubStorage(storage: Partial<Storage>) {
  (globalThis as { window?: unknown }).window = { localStorage: storage };
}

afterEach(() => {
  delete (globalThis as { window?: unknown }).window;
});

test("an unchanged signature keeps the saved identity", () => {
  assert.equal(identityForSignature("  Row  A Rita ", SAVED), SAVED);
});

test("a new or changed signature creates a new identity", () => {
  const first = identityForSignature(" Rita ", null);
  assert.equal(first.nickname, "Rita");

  const renamed = identityForSignature("Rico", SAVED);
  assert.equal(renamed.nickname, "Rico");
  assert.notEqual(renamed.avatarSeed, SAVED.avatarSeed);
});

test("signatures follow the nickname rules", () => {
  for (const signature of ["", "R", "-Rita", "Rita!", "x".repeat(21)]) {
    assert.throws(() => identityForSignature(signature, null));
  }
});

test("a signature is remembered between visits", () => {
  const items = new Map<string, string>();
  stubStorage({
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
  });
  saveIdentity(SAVED);
  assert.deepEqual([...items.keys()], ["premiere.identity.v1"]);
  assert.deepEqual(getStoredIdentity(), SAVED);
});

test("full storage does not stop the viewer from entering", () => {
  stubStorage({
    getItem: () => null,
    setItem: () => {
      throw new Error("QuotaExceededError");
    },
  });
  assert.doesNotThrow(() => saveIdentity(SAVED));
  assert.equal(getStoredIdentity(), null);
});
