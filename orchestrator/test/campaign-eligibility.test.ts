import assert from "node:assert/strict";
import test from "node:test";
import { isCampaignSendableMembership } from "../src/application/campaign-eligibility.js";

test("elegibilidade usa conta atual e identidade privada resolvível, sem exigir aprovação manual", () => {
  const member = {
    sourceAccountJid: "5511999999999@s.whatsapp.net",
    contact: {
      consentStatus: "OPTED_IN",
      phoneE164: "+5511999999999",
      externalRef: "5511999999999@s.whatsapp.net",
    },
  };
  assert.equal(
    isCampaignSendableMembership(member, "5511999999999@s.whatsapp.net"),
    true,
  );
  assert.equal(isCampaignSendableMembership({ ...member, contact: { ...member.contact, consentStatus: "PENDING" } }, "5511999999999@s.whatsapp.net"), true);
  assert.equal(isCampaignSendableMembership({ ...member, campaignStatus: "EXCLUDED" }, "5511999999999@s.whatsapp.net"), false);
  assert.equal(isCampaignSendableMembership({ ...member, contact: { ...member.contact, consentStatus: "OPTED_OUT" } }, "5511999999999@s.whatsapp.net"), false);
  assert.equal(
    isCampaignSendableMembership(member, "5511888888888@s.whatsapp.net"),
    false,
  );
});
