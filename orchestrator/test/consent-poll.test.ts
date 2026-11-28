import assert from "node:assert/strict";
import { createHash, randomBytes, createCipheriv, createHmac } from "node:crypto";
import { test } from "node:test";
import { decryptPollVote, proto } from "@whiskeysockets/baileys";
import { CONSENT_POLL_NO, CONSENT_POLL_YES, consentAnswerFromVote } from "../src/application/consent-poll.js";

const hash = (text: string) => createHash("sha256").update(Buffer.from(text)).digest();

test("a vote is read as yes or no", () => {
  assert.equal(consentAnswerFromVote([hash(CONSENT_POLL_YES)]), "YES");
  assert.equal(consentAnswerFromVote([hash(CONSENT_POLL_NO)]), "NO");
});

test("no choice or an unknown option changes nothing", () => {
  assert.equal(consentAnswerFromVote([]), null);
  assert.equal(consentAnswerFromVote([hash("outra coisa")]), null);
});

test("a vote encrypted like WhatsApp does decrypts to the chosen option", () => {
  const pollEncKey = randomBytes(32);
  const pollMsgId = "POLL123";
  const pollCreatorJid = "5511999990000@s.whatsapp.net";
  const voterJid = "5511888880000@s.whatsapp.net";
  const key0 = createHmac("sha256", new Uint8Array(32)).update(pollEncKey).digest();
  const decKey = createHmac("sha256", key0).update(Buffer.concat([Buffer.from(pollMsgId), Buffer.from(pollCreatorJid), Buffer.from(voterJid), Buffer.from("Poll Vote"), new Uint8Array([1])])).digest();
  const encIv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", decKey, encIv);
  cipher.setAAD(Buffer.from(`${pollMsgId}\u0000${voterJid}`));
  const plain = proto.Message.PollVoteMessage.encode({ selectedOptions: [hash(CONSENT_POLL_NO)] }).finish();
  const encPayload = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
  const vote = decryptPollVote({ encPayload, encIv }, { pollCreatorJid, pollMsgId, pollEncKey, voterJid });
  assert.equal(consentAnswerFromVote(vote.selectedOptions ?? []), "NO");
});
