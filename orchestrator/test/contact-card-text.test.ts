import assert from "node:assert/strict";
import test from "node:test";
import { contactCardText } from "../src/infrastructure/baileys/session-manager.js";

const vcard = (name: string, tel: string) =>
  `BEGIN:VCARD\r\nVERSION:3.0\r\nN:;${name};;;\r\nFN:${name}\r\n${tel}\r\nEND:VCARD`;

test("a shared contact shows its name and the WhatsApp number (waid)", () => {
  const text = contactCardText({
    contactMessage: {
      displayName: "Maria Souza 🌸",
      vcard: vcard("Maria Souza 🌸", "item1.TEL;waid=5554999887766:+55 54 99988-7766"),
    },
  });
  assert.equal(text, "👤 Maria Souza 🌸\n+55 54 99988-7766");
});

test("several shared contacts and a number without waid", () => {
  const text = contactCardText({
    contactsArrayMessage: {
      contacts: [
        { displayName: "Ana", vcard: vcard("Ana", "TEL;type=CELL:+55 (51) 3333-4444") },
        { displayName: "", vcard: vcard("Pedro", "TEL;type=CELL;waid=5521988887777:+55 21 98888-7777") },
      ],
    },
  });
  assert.equal(text, "👤 Ana\n+55 51 3333-4444\n\n👤 Pedro\n+55 21 98888-7777");
});

test("messages without contact cards are untouched", () => {
  assert.equal(contactCardText({ conversation: "oi" }), null);
});
