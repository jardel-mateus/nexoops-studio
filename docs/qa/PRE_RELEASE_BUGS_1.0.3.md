# Nexo Ops 1.0.3 — auditoria em andamento

Release bloqueada. O EXE anterior não está aprovado para distribuição.

Checkpoint inicial: `db51816018f44f5ec2c9c73fd41760b8647349ef`, tag `checkpoint/global-identity-1.0.3-20261007`. HEAD original: `6990b90`.
Backup privado verificado: `C:\ProgramData\NexoOps\backups\hardening-1.0.3-20261007-125847`.

## IDENTITY-001 — nome do remetente local salvo no destinatário

- Módulo: SessionManager / identidade / Central.
- Severidade: BLOCKER.
- Reprodução real: slot 2A, mensagens outgoing com `fromMe=true`; PN exibe nome da conta, LID da mesma pessoa preserva outro nome.
- Root cause: listener `messages.upsert` copiava `incoming.pushName` para o contato remoto sem verificar direção. Baileys usa esse campo como nome do remetente; o próprio Baileys só emite `contacts.update` remoto quando `!fromMe`.
- Arquivos: `orchestrator/src/infrastructure/baileys/session-manager.ts`, `orchestrator/src/application/contact-identity-service.ts`; fonte operacional atual correspondente em `.runtime/update-1.0.3/source/orchestrator/src`.
- Correção: gate central por origem antes do cache/resolver/persistência; extração de nome de mensagem rejeita `fromMe`; eventos de contato/histórico/chat e mapeamento LID/PN recebem origem e escopo da conta; o cache e a projeção de contatos revalidam nomes antigos. Comparação textual com o nome local não é usada como bloqueio, preservando homônimos legítimos.
- Recuperação: 19 registros comprovados no 2A, por origem PRIVATE_CHAT, pushName local, vínculo PN/LID e horário da mensagem outgoing. Backup específico antes da transação; sem apagar contatos, consentimento ou sessões.
- Reteste real: nomes corrigidos visíveis na Central; restart orchestrator, reconexão das quatro contas e restart Docker preservaram os nomes do 2A.
- Regressão: testes isolados de outgoing/LID/homônimo/local source, 100 sem nome → 10 nomes reais/90 sem nome, mais isolamento de identidade no fixture PostgreSQL. Não são prova de novo QR real.
- Status: correção global aplicada ao código-fonte e staging do update; 19 reparos comprovados preservados. Validação real de bootstrap de conta nova e troca de conta segue NOT TESTED; não aprovar release ainda.

## IDENTITY-002 — LOCAL_ACCOUNT tratado como DATABASE e hidratação sem origem

- Módulo: ContactIdentityService / cache SessionManager.
- Severidade: BLOCKER potencial reproduzido em teste.
- Reprodução: candidato persistido com `storedNameSource=LOCAL_ACCOUNT` era normalizado para DATABASE; snapshot de cache podia reclassificar apresentação persistida como nome novo do provider.
- Root cause: classificador não reservava LOCAL_ACCOUNT; hidratação descartava nameSource.
- Correção: fonte explícita proibida em resolver central; gate antes de cache/persistência; hidratação preserva source e lê proveniência de metadata.
- Teste: regressão genérica A/B/C e 100 contatos passa em teste de código.
- Reteste de código: 5 regressões direcionadas passam, incluindo o parser do legado e o cenário genérico multi-conta; compilação do orchestrator fonte e staging passa. Imagem derivada do candidato executou pipeline Prisma isolado: 3 contas sintéticas × 100 contatos, 10 nomes reais/90 sem nome, 0 vazamentos locais; contexto obsoleto de troca rejeitado.
- Reteste da imagem instalada: PENDENTE para a extensão global.
- Status: correção de código concluída; validação instalada/bootstrap/troca real PENDENTE.

## IDENTITY-004 — proveniência perdida na reentrada do cache e projeção do catálogo

- Módulo: SessionManager / catálogo de contatos.
- Severidade: BLOCKER potencial; relacionado a IDENTITY-001/002.
- Reprodução: um snapshot com origem `LOCAL_ACCOUNT` podia ser rejeitado na primeira validação e, ainda assim, um nome já presente no cache ser reaproveitado sem sua proveniência; a projeção de catálogo também omitira a origem ao chamar o resolver.
- Root cause: os caminhos de merge do cache e `listAvailableContacts` transportavam valores de nome sem transportar `nameOrigin`.
- Arquivos: `orchestrator/src/infrastructure/baileys/session-manager.ts` e o correspondente em `.runtime/update-1.0.3/source/orchestrator/src/infrastructure/baileys/session-manager.ts`.
- Correção: preservar/revalidar origem em cada campo reaproveitado; ler marcadores legados (`identityRepair`) durante hidratação; carimbar eventos Baileys da conta corrente antes de cache/persistência; manter origem em lista/projeção.
- Teste/reteste: 5 testes de regressão focados aprovados; builds TypeScript do fonte e staging aprovados; imagem candidata isolada aprovada no pipeline sintético A/B/C. A imagem instalada ainda não contém esta extensão.
- Status: correção no fonte concluída; reteste do produto instalado e fluxo físico de nova conta/troca não executados. Release permanece bloqueada.

## Evidência e limites

## IDENTITY-003 — nomes globais reaproveitados após troca de conta no mesmo slot

- Severidade: BLOCKER.
- Reprodução: PostgreSQL isolado, contas sintéticas A e B no mesmo slot, 100 contatos. Dez nomes de A apareceram em B antes de B fornecer qualquer nome.
- Root cause: `ContactIdentityService.resolveMany` aceitava `Contact.firstName` porque `preferredInstanceId` era o mesmo slot; eventos reanexam memberships à conta nova, sem tornar o nome global propriedade dessa conta.
- Correção: resolver operacional com accountIdentityJid não usa fallback de Contact global. Importação/edição própria usa AccountContactIdentity e origem explícita. Projeções de catálogo também preservam e reaplicam proveniência antiga antes de usar qualquer nome.
- Reteste: PENDENTE. Não é teste de troca real pelo WhatsApp.


Histórico real novo não foi fornecido nas reconexões observadas. Bootstrap novo via QR, troca real de conta e reboot Windows: NOT TESTED nesta rodada. Solicitadas contas de teste ao usuário; contas existentes não serão removidas.

Demais itens da auditoria completa (envios/mídias/scroll/preferências/66 sessões/updater final) continuam pendentes de execução nesta rodada. Resultados de testes anteriores não são automaticamente promovidos a PASS desta auditoria.
