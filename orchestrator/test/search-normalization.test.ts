import test from "node:test";
import assert from "node:assert/strict";
import { normalizeSearchText } from "../src/application/search-normalization.js";

test("inbox search keys match accented names without accents or case", () => {
  const name = normalizeSearchText("João Mateus");
  assert.equal(name, "joao mateus");
  assert.ok(name.includes(normalizeSearchText("joa")));
  assert.ok(name.includes(normalizeSearchText("JOAO")));
  assert.ok(name.includes(normalizeSearchText(" joão ")));
});
