import assert from "node:assert/strict";
import test from "node:test";
import { brazilPhoneVariants, sameBrazilPhone } from "../src/domain/brazil-phone.js";

test("a mobile typed with the 9th digit also tries the form without it", () => {
  assert.deepEqual(brazilPhoneVariants("+55 54 99943-0950"), ["5554999430950", "555499430950"]);
});

test("a mobile without the 9th digit also tries the form with it", () => {
  assert.deepEqual(brazilPhoneVariants("555499430950"), ["555499430950", "5554999430950"]);
});

test("landlines and foreign numbers have a single form", () => {
  assert.deepEqual(brazilPhoneVariants("+55 54 3333-1234"), ["555433331234"]);
  assert.deepEqual(brazilPhoneVariants("+1 415 555 0101"), ["14155550101"]);
  assert.deepEqual(brazilPhoneVariants(""), []);
});

test("both forms are the same phone, different numbers are not", () => {
  assert.equal(sameBrazilPhone("+5554999430950", "+555499430950"), true);
  assert.equal(sameBrazilPhone("+555499430950", "+5554999430950"), true);
  assert.equal(sameBrazilPhone("+555499430950", "+555499430950"), true);
  assert.equal(sameBrazilPhone("+555499430950", "+555499430951"), false);
  assert.equal(sameBrazilPhone("+555499430950", null), false);
});
