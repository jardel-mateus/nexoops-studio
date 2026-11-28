import test from "node:test";
import assert from "node:assert/strict";
import {
  leadingSlotMarker,
  matchesCampaignAudience,
  normalizeCampaignAudienceText,
  resolveCampaignAudienceRule,
} from "../src/application/campaign-audience-rule.js";

test("parses observed account names from the original platform", () => {
  const oneA = resolveCampaignAudienceRule({ mode: "AUTO", slotCode: "1A" });
  const twoA = resolveCampaignAudienceRule({ mode: "AUTO", slotCode: "2A" });

  assert.equal(leadingSlotMarker("1️⃣🅰️🖥️CNPJ🏬F SHC..."), "1A");
  assert.equal(leadingSlotMarker("2️⃣🅰️🖥️CNPJ🏥F FARMAMED..."), "2A");
  assert.equal(leadingSlotMarker("2️⃣🅰️🔵🖥️CNPJ🏥F HOSPIFARMA..."), "2A");
  assert.ok(matchesCampaignAudience("2️⃣🅰️🔵🖥️CNPJ🏥F HOSPIFARMA...", twoA));
  assert.ok(matchesCampaignAudience("1️⃣🅰️🖥️CNPJ🏬F REDE VIDA...", oneA));
});

test("accepts normalized textual, bracketed and emoji-separated slot markers", () => {
  const rule = resolveCampaignAudienceRule({ mode: "AUTO", slotCode: "2A" });
  for (const name of ["2A FARMAMED", "2 A FARMAMED", "[2A] FARMAMED", "🔵2🔵A FARMAMED"]) {
    assert.ok(matchesCampaignAudience(name, rule), name);
  }
  assert.equal(normalizeCampaignAudienceText("2️⃣🅰️🔵🖥️"), "2A");

  const outerRegion = resolveCampaignAudienceRule({ mode: "AUTO", slotCode: "33B" });
  assert.equal(leadingSlotMarker("3️⃣3️⃣🅱️ OFERTAS..."), "33B");
  assert.ok(matchesCampaignAudience("33B OFERTAS...", outerRegion));
  assert.equal(matchesCampaignAudience("3B3 OFERTAS...", outerRegion), false);
});

test("emoji slot marker glued to the name still belongs to that slot", () => {
  const oneA = resolveCampaignAudienceRule({ mode: "AUTO", slotCode: "1A" });
  const oneB = resolveCampaignAudienceRule({ mode: "AUTO", slotCode: "01B" });
  assert.equal(leadingSlotMarker("1️⃣🅰️Jardel"), "1A");
  assert.ok(matchesCampaignAudience("1️⃣🅰️Jardel", oneA));
  assert.ok(matchesCampaignAudience("1️⃣🅱️João", oneB));
  assert.equal(matchesCampaignAudience("1️⃣🅰️Jardel", oneB), false);
  assert.equal(matchesCampaignAudience("1Abel", oneA), false);
});

test("requires a leading complete slot marker and rejects false positives", () => {
  const rule = resolveCampaignAudienceRule({ mode: "AUTO", slotCode: "2A" });
  for (const name of ["FARMAMED 2A", "12 A FARMAMED", "2B FARMAMED", "2Alpha FARMAMED", "22A FARMAMED"]) {
    assert.equal(matchesCampaignAudience(name, rule), false, name);
  }
});

test("custom prefixes are token-bounded and all-eligible intentionally bypasses markers", () => {
  const custom = resolveCampaignAudienceRule({ mode: "CUSTOM", customMarker: "VIP" });
  const all = resolveCampaignAudienceRule({ mode: "ALL_ELIGIBLE", slotCode: "2A" });
  assert.ok(matchesCampaignAudience("VIP FARMAMED", custom));
  assert.equal(matchesCampaignAudience("VIPER FARMAMED", custom), false);
  assert.ok(matchesCampaignAudience("Sem identificador regional", all));
});
