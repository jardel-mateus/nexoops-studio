# Orquestrador multi-instância

O dashboard é apenas o plano de controlo. Baileys, BullMQ e Prisma executam no serviço Node em `orchestrator/`; não devem rodar em funções edge ou browser.

```text
Dashboard Next.js -> API Fastify -> PostgreSQL (estado, auditoria, checkpoint)
                              -> Redis/BullMQ (uma fila serial por instância)
Worker Host -> SessionManager -> Baileys WebSocket -> fonte de promoções selecionada
            -> Ollama local (variação por destinatário)
```

Cada `Instance` possui um *lease* em PostgreSQL. Só o processo que renovou esse lease pode manter o socket e consumir a fila `message-dispatch:<instanceId>`. Se o processo falhar, o lease expira e outra réplica assume a sessão e sua fila. O worker atualiza a linha individual do destinatário e o checkpoint na mesma transação; o checkpoint acelera a retomada, mas a verdade de recuperação é o estado idempotente de cada destinatário.

As 66 posições regionais são as próprias linhas `Instance`, identificadas de forma única por `(regionNumber, slot)`. O seed cria `1A`/`1B` até `33A`/`33B` e uma `RecipientList` exclusiva por slot, mas deixa `enabled=false`, `phoneNumber=null` e `status=PROVISIONING`. O `WorkerHost` exige posição habilitada e telefone confirmado antes de criar workers; portanto o seed não provoca 66 conexões. A ação explícita do painel **Conectar WhatsApp** é a única exceção: ela abre uma sessão sem telefone prévio para obter QR, cifra as credenciais no banco e só habilita o worker depois que a conta confirma a conexão.

O operador escolhe um grupo que a conta conectada acessa. Mensagens recebidas desse grupo são armazenadas em forma segura (tipo, horário e preview textual, sem auth state nem binários) e exigem seleção humana antes de criar campanha. Campanhas originadas da promoção preservam texto, com variação Ollama desativada; mídia e documentos são rejeitados claramente neste MVP para evitar encaminhamento parcial.

O envio pressupõe destinatários com `consentStatus=OPTED_IN`. Uma incerteza de transporte depois de transmitir o pedido é marcada como `UNKNOWN`, não reenviada automaticamente: isso prioriza não duplicar mensagens sobre tentar recuperar uma confirmação ambígua.
