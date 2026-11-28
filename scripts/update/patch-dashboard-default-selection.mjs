import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const assetsDir = "/app/dist/client/assets";
const files = (await readdir(assetsDir)).filter((name) => name.startsWith("page-") && name.endsWith(".js"));
const styleFiles = (await readdir(assetsDir)).filter((name) => name.endsWith(".css"));
const selectionPattern = /d\(n\),l\(r\),([A-Za-z_$][A-Za-z0-9_$]*)\(e=>\{if\(Object\.keys\(e\)\.length>0\)return e;let t=r\.find\(e=>e\.connected\)\?\.regionNumber;return t\?\{\[t\]:!0\}:\{\}\}\)/g;
// Earlier installers already contain an A-preferred account selector. Replace
// that selector too: the requested default is every connected A/B slot, with
// each slot's contacts filtered by its complete code (1A, 1B, 8A, 8B...).
const existingSelectionPattern = /d\(n\),l\(r\),b\(\(\)=>\{let e=new Map;for\(let t of r\)if\(t\.connected\)\{let n=t\.regionNumber\?\?0,o=e\.get\(n\);\(!o\|\|t\.slot===\"A\"&&o\.slot!==\"A\"\)&&e\.set\(n,t\)\}return\[\.\.\.e\.values\(\)\]\.map\(e=>e\.id\)\}\)/;
const existingAllConnectedSelectionPattern = /d\(n\),l\(r\),b\(\(\)=>r\.filter\(e=>e\.connected\)\.map\(e=>e\.id\)\),/;
const existingAccountAudiencePattern = /t===i\|\|t\.startsWith\(i\+\" \"\)/;
const existingModePattern = /Promise\.all\(y\.map\(async e=>\[e,await [A-Za-z_$][A-Za-z0-9_$]*\(e,F,\x60AUDIENCE\x60\)\]\)\)/;
const modePattern = /([A-Za-z_$][A-Za-z0-9_$]*)=e=>\{o\(e\),([A-Za-z_$][A-Za-z0-9_$]*)\(e===\x60contacts\x60\?5:30\),i\(\x60editor\x60\),([A-Za-z_$][A-Za-z0-9_$]*)\(\x60\x60\)\}/g;
const accountAudiencePattern = /try\{let t=await ([A-Za-z_$][A-Za-z0-9_$]*)\(e,F,\x60AUDIENCE\x60\);k\(n=>\(\{\.\.\.n,\[e\]:t\}\)\)\}/g;
let replacements = 0;
let modeReplacements = 0;
let accountAudienceReplacements = 0;
let styleReplacements = 0;
let forwardingReplacements = 0;
let messageAnchorReplacements = 0;
let quoteReplacements = 0;
let replyComposerReplacements = 0;
const tick = String.fromCharCode(96);
// Keep this normalization in the shipped compatibility patch because the
// dashboard base is a prebuilt bundle.  WhatsApp's keycap/boxed-letter glyphs
// must behave exactly like the ASCII slot code for automatic selection.
const audienceNameExpression = 'String(e.name??"").normalize("NFKC").trim().toLocaleUpperCase(' + tick + 'pt-BR' + tick + ').replace(/([0-9])\\uFE0F?\\u20E3/g,"$1").replace(/\\u{1F170}\\uFE0F?/gu,"A").replace(/\\u{1F171}\\uFE0F?/gu,"B").replace(/\\u{1F1E6}/gu,"A").replace(/\\u{1F1E7}/gu,"B").replace(/[\\uFE0F\\u200D]/gu,"").replace(/^[^0-9]*/u,"")';
const audienceMatchExpression = (code) => `${code}&&(t===${code}||t.startsWith(${code})&&(!Array.from(t.slice(${code}.length))[0]||/[\\s\\-_:|A-ZÀ-Ý\\p{Extended_Pictographic}]/u.test(Array.from(t.slice(${code}.length))[0])))`;

for (const name of files) {
  const path = join(assetsDir, name);
  const source = await readFile(path, "utf8");
  const loaderSetter = source.match(/([A-Za-z_$][A-Za-z0-9_$]*)=async\(e,t=F,n=\x60AUDIENCE\x60\)=>/)?.[1];
  const selectedAccounts = source.replace(selectionPattern, (_match, regionSetter) => {
    replacements += 1;
    // Preselect every connected slot. The audience filter below keeps each
    // account isolated, so 1A cannot receive 1B/8A contacts.
    return 'd(n),l(r),b(()=>r.filter(e=>e.connected).map(e=>e.id)),'
      + regionSetter
      + "(e=>{if(Object.keys(e).length>0)return e;let t=r.find(e=>e.connected)?.regionNumber;return t?{[t]:!0}:{}})";
  });
  const normalizedAccounts = selectedAccounts.replace(existingSelectionPattern, () => {
    replacements += 1;
    return 'd(n),l(r),b(()=>r.filter(e=>e.connected).map(e=>e.id))';
  });
  if (normalizedAccounts === selectedAccounts && existingAllConnectedSelectionPattern.test(selectedAccounts)) replacements += 1;
  const withAccountAudience = normalizedAccounts.replace(accountAudiencePattern, (_match, loaderSetter) => {
    accountAudienceReplacements += 1;
    const prefixFilter = 'let r=c.find(t=>t.id===e),i=(r?.code??"").trim().toLocaleUpperCase(' + tick + 'pt-BR' + tick + '),o=(C[e]??[]).filter(e=>{let t=' + audienceNameExpression + ';return ' + audienceMatchExpression("i") + '}).map(e=>e.id);';
    return "try{let t=await " + loaderSetter + "(e,F," + tick + "AUDIENCE" + tick + ");" + prefixFilter + "k(n=>({...n,[e]:t.filter(e=>o.includes(e))}))}";
  });
  if (withAccountAudience === normalizedAccounts && existingAccountAudiencePattern.test(source)) {
    accountAudienceReplacements += 1;
  }
  const withAudienceLoading = withAccountAudience.replace(modePattern, (_match, modeSetter, intervalSetter, noticeSetter) => {
    modeReplacements += 1;
    // Entering Contacts loads the audience for every preselected account
    // immediately. The prefix check is slot-specific: 1A contacts stay in
    // 1A, 1B contacts stay in 1B, and so on. A numeric-only region fallback
    // is intentionally not used because it would mix A and B.
    const body = [
      modeSetter, "=e=>{o(e),", intervalSetter, "(e===", tick, "contacts", tick, "?5:30),i(", tick, "editor", tick, "),", noticeSetter, "(", tick, tick, "),e===", tick, "contacts", tick,
      "&&y.length>0&&(g(y),Promise.all(y.map(async e=>[e,await ", loaderSetter ?? "Ve", "(e,F,", tick, "AUDIENCE", tick, ")]))",
      '.then(e=>{let t=Object.fromEntries(e.map(([e,t])=>[e,t]));for(let e of y){let n=c.find(t=>t.id===e),o=(n?.code??"").trim().toLocaleUpperCase(', tick, 'pt-BR', tick, '),i=(C[e]??[]),a=t[e]??[],s=i.filter(e=>{let t=' + audienceNameExpression + ';return ' + audienceMatchExpression("o") + '}).map(e=>e.id);t[e]=a.filter(e=>s.includes(e))}M(Object.fromEntries(y.map(e=>[e,', tick, 'AUDIENCE', tick, ']))),k(t)})',
      ".catch(e=>{", noticeSetter, "(e instanceof Error?e.message:", tick, "Não foi possível carregar os contatos privados.", tick, ")}).finally(()=>g([])))}",
    ].join("");
    return body;
  });
  if (withAudienceLoading === withAccountAudience && existingModePattern.test(source)) {
    modeReplacements += 1;
  }
  // Keep every rendered message addressable by its WhatsApp provider id. The
  // legacy dark dashboard renders the reply preview as a plain blockquote;
  // turn it into a real button that scrolls to the quoted message in the same
  // conversation. The fallback ids also support old rows that only expose an
  // id inside mediaMetadata.quote.
  const withMessageAnchors = withAudienceLoading.replace(
    /\(0,Z\.jsxs\)\(`article`,\{className:`conversation-bubble \$\{e\.fromMe\?`is-outgoing`:`is-incoming`\}`,children:/g,
    '(0,Z.jsxs)(`article`,{className:`conversation-bubble ${e.fromMe?`is-outgoing`:`is-incoming`}`,"data-message-id":e.id,"data-provider-message-id":e.providerMessageId??e.id,children:'
  );
  messageAnchorReplacements += (withAudienceLoading.match(/\(0,Z\.jsxs\)\(`article`,\{className:`conversation-bubble \$\{e\.fromMe\?`is-outgoing`:`is-incoming`\}`,children:/g) ?? []).length;
  const withClickableQuotes = withMessageAnchors.replace(
    /\(0,Z\.jsx\)\(`blockquote`,\{className:`conversation-quote`,children:String\(n\.quote\.text\)\}\)/g,
    '(0,Z.jsx)(`button`,{type:`button`,className:`conversation-quote conversation-quoted-preview`,onClick:()=>{let t=[e.quotedMessageId,n.quote?.messageId,n.quote?.id].filter(Boolean).map(e=>String(e).trim()).filter(Boolean);if(!t.length)return;let r=[...document.querySelectorAll("[data-provider-message-id],[data-message-id]")].find(e=>[e.getAttribute("data-provider-message-id"),e.getAttribute("data-message-id")].filter(Boolean).some(e=>t.includes(String(e).trim())));if(!r)return;r.scrollIntoView({behavior:`smooth`,block:`center`});r.classList.add(`conversation-message-highlight`);setTimeout(()=>r.classList.remove(`conversation-message-highlight`),1400)},title:`Ir para a mensagem respondida`,children:String(n.quote.text)})'
  );
  quoteReplacements += (withMessageAnchors.match(/\(0,Z\.jsx\)\(`blockquote`,\{className:`conversation-quote`,children:String\(n\.quote\.text\)\}\)/g) ?? []).length;
  // The reply chip shown above the composer is also a WhatsApp-style
  // navigation target. It uses the row id captured when the user presses
  // Responder; both row and provider ids are now present on each article.
  const withClickableComposerReplies = withClickableQuotes.replace(
    /([A-Za-z_$][A-Za-z0-9_$]*)&&\(0,Z\.jsxs\)\(`div`,\{className:`reply-composer-chip`,role:`status`,children:\[/g,
    (_match, stateVar) => {
      replyComposerReplacements += 1;
      const navigate = `e=>{if(e.target?.closest?.("button"))return;let t=String(${stateVar}?.id??"").trim();if(!t)return;let r=[...document.querySelectorAll("[data-provider-message-id],[data-message-id]")].find(e=>[e.getAttribute("data-provider-message-id"),e.getAttribute("data-message-id")].filter(Boolean).some(e=>String(e).trim()===t));if(!r)return;r.scrollIntoView({behavior:\`smooth\`,block:\`center\`});r.classList.add(\`conversation-message-highlight\`);setTimeout(()=>r.classList.remove(\`conversation-message-highlight\`),1400)}`;
      return `${stateVar}&&(0,Z.jsxs)(\`div\`,{className:\`reply-composer-chip\`,role:\`button\`,tabIndex:0,"data-reply-message-id":${stateVar}?.id,onClick:${navigate},children:[`;
    },
  );
  if (withClickableComposerReplies !== source) await writeFile(path, withClickableComposerReplies, "utf8");

  // The original dashboard used a legacy one-message request.  Send the
  // explicit multi-message contract so forwarding remains stable when the
  // browser has a cached bundle, while the API still accepts the old shape.
  const forwardingContract = 'body:JSON.stringify({source:re.kind===`GROUP`?{kind:`GROUP`,instanceId:c,groupId:re.groupId,messageId:re.messageId}:{kind:`PRIVATE`,messageId:re.messageId},destinations:e})';
  const currentForwardingContract = 'body:JSON.stringify({sourceKind:re.kind,sourceMessageIds:[re.messageId],destinations:e})';
  const forwardingResponse = 'n=t.results.filter(e=>e.status===`SENT`).length,r=t.results.length-n';
  const currentForwardingResponse = 'n=t.forwarded??0,r=Array.isArray(t.failed)?t.failed.length:0';
  let forwardingSource = withClickableComposerReplies;
  if (forwardingSource.includes(forwardingContract)) {
    forwardingSource = forwardingSource.replace(forwardingContract, currentForwardingContract);
    forwardingReplacements += 1;
  }
  if (forwardingSource.includes(forwardingResponse)) {
    forwardingSource = forwardingSource.replace(forwardingResponse, currentForwardingResponse);
    forwardingReplacements += 1;
  }
  if (forwardingSource !== withAudienceLoading) await writeFile(path, forwardingSource, "utf8");

  // The full-r1 dashboard keeps the WhatsApp listener alive in Docker while
  // the Electron window is closed. When the user returns to an open
  // conversation after a longer period away, reload that modal once so its
  // list/detail requests include messages that arrived while it was hidden.
  // This is deliberately scoped to the conversation modal and does not alter
  // the visual front or reload the home dashboard on every window switch.
  const resumeRefreshPatch = `
/* NEXOOPS_RESUME_REFRESH_R54 */
(()=>{try{if(window.__NEXOOPS_RESUME_REFRESH_R54__)return;window.__NEXOOPS_RESUME_REFRESH_R54__=1;let e=0;const t=()=>{if(document.visibilityState===\"hidden\"){e||(e=Date.now());return}if(e&&Date.now()-e>4000){e=0;document.querySelector(\".conversation-center\")&&window.location.reload()}};document.addEventListener(\"visibilitychange\",t,{passive:true});window.addEventListener(\"pageshow\",t,{passive:true});window.addEventListener(\"focus\",t,{passive:true})}catch{}})();
`;
  const withResumeRefresh = forwardingSource.includes("NEXOOPS_RESUME_REFRESH_R54")
    ? forwardingSource
    : forwardingSource + resumeRefreshPatch;
  if (withResumeRefresh !== source) await writeFile(path, withResumeRefresh, "utf8");
}

// Keep the existing dashboard design and only give the conversation modal and
// composer a little more room. The marker makes the patch idempotent when a
// customer retries the same updater or a later updater uses this image.
const conversationSizePatch = `
/* NEXOOPS_CONVERSATION_SIZE_R13 */
.conversation-backdrop{padding:12px!important}
.conversation-center,.conversation-center.modal-full{width:min(1520px,100%)!important;height:min(900px,calc(100vh - 24px))!important;max-width:none!important;border-radius:var(--radius-lg)!important}
.conversation-center-body{grid-template-columns:minmax(340px,370px) minmax(0,1fr)!important}
.conversation-composer textarea{min-height:150px!important;max-height:260px!important}
.conversation-composer .reply-composer-chip{max-width:100%!important;min-width:0!important;overflow:hidden!important}
.conversation-composer .reply-composer-chip-text{min-width:0!important;overflow:hidden!important;text-overflow:ellipsis!important;white-space:nowrap!important}
.conversation-composer:has(.reply-composer-chip){flex-wrap:wrap!important;align-items:flex-end!important}
.conversation-composer:has(.reply-composer-chip) .conversation-composer-tools{flex:0 0 100%!important;width:100%!important;min-width:0!important}
.conversation-composer:has(.reply-composer-chip)>textarea{display:block!important;flex:1 1 auto!important;width:auto!important;min-width:0!important}
.conversation-quoted-preview{cursor:pointer!important;border:0!important;color:inherit;text-align:left;font:inherit}
.reply-composer-chip{cursor:pointer!important}
.reply-composer-chip:focus-visible{outline:2px solid var(--primary)!important;outline-offset:2px}
.conversation-quoted-preview:hover{filter:brightness(1.12)}
.conversation-message-highlight{animation:nexoops-message-highlight 1.4s ease-out}
@keyframes nexoops-message-highlight{0%{box-shadow:0 0 0 3px var(--primary)}100%{box-shadow:0 0 0 0 transparent}}
@media (max-width:760px){.conversation-backdrop{padding:7px!important}.conversation-center,.conversation-center.modal-full{width:100%!important;height:calc(100vh - 14px)!important;border-radius:var(--radius-md)!important}.conversation-composer textarea{min-height:100px!important;max-height:200px!important}.conversation-composer:has(.reply-composer-chip)>textarea{flex-basis:calc(100% - 82px)!important}}
`;
for (const name of styleFiles) {
  const path = join(assetsDir, name);
  const source = await readFile(path, "utf8");
  if (source.includes("NEXOOPS_CONVERSATION_SIZE_R13")) {
    styleReplacements += 1;
    continue;
  }
  await writeFile(path, source + conversationSizePatch, "utf8");
  styleReplacements += 1;
}

// Dashboard image tags are preserved across customer installations, but the
// minified bundle hash can differ after a Docker refresh. A missing optional
// selector pattern must not abort the entire updater: the orchestrator-side
// account isolation and 15+15 scheduler remain valid, and the original UI is
// safer than leaving the customer on an uninstalled/partially built image.
if (replacements === 0) console.warn("Rotina de contas do multi-envio não correspondeu a este bundle; front original preservado.");
if (modeReplacements === 0) console.warn("Rotina de carregamento automático não correspondeu a este bundle; front original preservado.");
if (accountAudienceReplacements === 0) console.warn("Rotina de seleção por prefixo não correspondeu a este bundle; front original preservado.");
if (forwardingReplacements === 0) console.warn("Rotina de encaminhamento já está atualizada ou não correspondeu a este bundle; front original preservado.");
if (quoteReplacements === 0) console.warn("Prévia de resposta não correspondeu ao bundle; front original preservado.");
if (replyComposerReplacements === 0) console.warn("Prévia de resposta no campo de digitação não correspondeu ao bundle; front original preservado.");
if (messageAnchorReplacements === 0) console.warn("Âncoras de mensagem não corresponderam ao bundle; front original preservado.");
if (styleReplacements === 0) {
  throw new Error("Não foi encontrado o CSS do painel de conversas.");
}
console.log("Seleção padrão aplicada em " + replacements + " bundle(s); público automático em " + modeReplacements + " bundle(s); seleção por conta em " + accountAudienceReplacements + " bundle(s); encaminhamento em " + forwardingReplacements + " bundle(s); âncoras em " + messageAnchorReplacements + " bundle(s); prévias clicáveis em " + quoteReplacements + " bundle(s); previews do campo em " + replyComposerReplacements + " bundle(s); tamanho do chat em " + styleReplacements + " stylesheet(s).");
