import fs from 'node:fs';
import path from 'node:path';
const root = path.resolve('.runtime/update-1.0.3/source');
const pattern = /^<<<<<<< .*\n([\s\S]*?)^\|\|\|\|\|\|\| .*\n[\s\S]*?^=======\n([\s\S]*?)^>>>>>>> .*$(?:\n)?/gm;
function resolve(file, choose) {
  const p = path.join(root, file); let index = 0;
  const result = fs.readFileSync(p, 'utf8').replace(pattern, (_, current, patch) => choose(++index, current, patch));
  if (result.includes('<<<<<<<')) throw new Error(file);
  fs.writeFileSync(p, result);
}
resolve('app/globals.css', (_, current) => current);
resolve('orchestrator/src/application/contact-service.ts', () => '    private readonly sessions: WhatsAppProvider,\n    private readonly directory?: WhatsAppDirectoryService,\n');
resolve('orchestrator/src/application/inbox-service.ts', (i, current, patch) => i === 1 ? current : patch.replace(/    const decoded[\s\S]*?    };\n/, '    return await decodeMediaInput(input);\n'));
resolve('orchestrator/src/infrastructure/baileys/session-manager.ts', (i, current, patch) => {
  if (i === 1) return current.replace('ContactIdentityService }', 'ContactIdentityService, resolveBestContactName }');
  if (i === 2) return '    if (!isCurrent()) return;\n    const resolvedProviderMetadata = { ...providerMetadata, ...(identity.nameSource ? { nameSource: identity.nameSource } : {}) };\n    const resolvedIdentityName = !identity.hasName || isLocalAccountName(identity.displayName, localAccountNames)\n';
  if (i === 3) return '          nameSource: persistedDisplayName ? (persistedDisplayName === displayName ? identity.nameSource : existingProviderNameSource) : null,\n';
  return patch.replace(': { displayName: null, nameSource: null }),', ': {}),');
});
// The centralized resolver owns name precedence; retain the newer generation guards.
{
  const p = path.join(root, 'orchestrator/src/infrastructure/baileys/session-manager.ts');
  const s = fs.readFileSync(p, 'utf8');
  fs.writeFileSync(p, s.replace(/    const resolvedContactName = resolveProviderContactName\(\{[\s\S]*?    const displayName = resolvedContactName.displayName;/, '    const displayName = resolvedIdentityName;'));
}
resolve('app/page.tsx', (i, current, patch) => {
  if (i === 1) return patch.replace('mediaKind: mimeType.startsWith', 'mediaKind: sticker ? "STICKER" : mimeType.startsWith');
  if (i === 2) return current.replace('mediaKind: "AUDIO"', 'fileSizeBytes: blob.size, mediaKind: "AUDIO"');
  if (i === 3 || i === 4) return patch.replace('text: text.trim(),', 'text: text.trim(), ...(quotedMessage ? { quotedMessageId: quotedMessage.id } : {}),');
  if (i === 5) return '      setQuotedMessage(null);\n' + patch.replace('      } catch (refreshCause)', current.slice(current.indexOf('      if (selectedId && preserveScroll)')) + '      } catch (refreshCause)');
  if (i === 6 || i === 8) {
    const details = patch.match(/<span className="conversation-media-file-details">[\s\S]*?<\/small><\/span>/)?.[0];
    if (!details) throw new Error('Missing media details');
    return current.replace('<button type="button" className="icon-action" onClick={() => setMedia(null)}', details + '<button type="button" className="icon-action" onClick={() => setMedia(null)}');
  }
  if (i === 7 || i === 9) return current.replace('sending ? "Enviando…"', 'sending ? media?.mimeType.startsWith("audio/") ? "Enviando áudio…" : "Enviando…"');
  if (i === 10) return current + patch.slice(patch.indexOf('  const syncNames'));
  if (i === 11) return current + patch.split('\n')[0] + '\n';
  throw new Error('Unexpected conflict ' + i);
});
console.log('Reviewed conflict resolution complete');
