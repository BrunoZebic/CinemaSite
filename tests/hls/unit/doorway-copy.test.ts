import assert from "node:assert/strict";
import test from "node:test";
import {
  doorwayCopy,
  footerDisplayStateToText,
} from "../../../lib/video/hlsPresentationState";

test("the doors say what a tap does in every state they appear in", () => {
  assert.equal(doorwayCopy("WAITING", false).label, "Enter the projection room");
  assert.equal(doorwayCopy("LIVE", false).label, "Slip into the projection room");
  assert.equal(doorwayCopy("LIVE", true).label, "Return to your seat");
});

test("only WAITING promises a film that has yet to start", () => {
  assert.match(doorwayCopy("WAITING", false).hint, /starts on its own/);
  assert.match(footerDisplayStateToText("WAITING_PRIMED"), /starts on its own/);
  for (const entered of [false, true]) {
    const copy = doorwayCopy("LIVE", entered);
    assert.doesNotMatch(copy.hint, /starts/);
    assert.equal(copy.sign, "Film Running");
  }
});
