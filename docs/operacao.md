# Nexo Orquestrador Regional

Sistema operacional de mensageria WhatsApp com 66 posições regionais (`1A` a `33B`), sessões Baileys isoladas, PostgreSQL/Prisma, BullMQ/Redis e dashboard autenticado. O frontend não cria contadores locais: QR, contatos, operação, checkpoints, logs e progresso são lidos da API e do banco.

## Início local no Windows

O caminho normal é executar somente [install.bat](../install.bat) uma vez e depois [start.bat](../start.bat). Não é necessário instalar PostgreSQL, Redis, dependências npm ou executar migrations manualmente.

- `install.bat` gera `.env` uma única vez e detecta Docker Desktop. Se Docker não existir, ele explica o comando administrativo `./scripts/install.ps1 -InstallDocker`; não instala nada silenciosamente.
- `start.bat` constrói/inicia os containers, aguarda healthchecks, aplica `prisma migrate deploy`, roda o seed idempotente, executa o smoke test e abre `http://localhost:3000`.
- A senha administrativa inicial fica somente em `.runtime/initial-admin-password.txt`. Ela não é commitada nem enviada ao navegador após o login.
- `status.bat`, `restart.bat`, `stop.bat` e `backup.bat` controlam a operação. `backup.bat` produz um dump PostgreSQL e uma cópia privada da configuração em `backups/`.

O arquivo [.env.example](../.env.example) documenta as variáveis. O bootstrap preserva `SESSION_ENCRYPTION_KEY`: regenerá-la invalidaria a leitura das credenciais Baileys já cifradas.

## Arquitetura executada

```text
Browser autenticado ──> Dashboard (3000) ── token server-side ──> Orchestrator (3001)
                                                               ├─ PostgreSQL privado
                                                               ├─ Redis/BullMQ privado
                                                               └─ Baileys por slot, com lease PostgreSQL
```

- O `docker-compose.yml` mantém volumes `postgres_data`, `redis_data`, `whatsapp_sessions` e `application_logs`. PostgreSQL e Redis não têm portas publicadas.
- O orquestrador só fica `ready` quando Prisma, PostgreSQL, Redis e BullMQ respondem. `GET /health` é liveness e `GET /health/ready` é readiness.
- O seed cria e atualiza exatamente 66 instâncias e 66 listas exclusivas. Slots recém-criados são desabilitados e não abrem sockets.
- Auth state Baileys é cifrado com AES-256-GCM antes de persistir. QR é temporário, nunca entra em logs; tokens, leases e auth state não são serializados para o dashboard.
- Cada campanha selecionada pelo operador usa lotes de cinco, opt-in obrigatório, idempotência por destinatário e checkpoint transacional. Em transporte ambíguo, o contato fica `UNKNOWN`, sem reenvio automático.

## Fluxo operacional

1. Entre no dashboard e abra o slot regional desejado.
2. Clique em **Conectar WhatsApp** e escaneie o QR apresentado; não é preciso digitar número antes. **Desconectar** preserva credenciais; **Remover conta** exige digitar a confirmação e apaga credenciais cifradas.
3. Em **Contatos**, adicione ou importe CSV (`name,phone,optin`). Contatos sem opt-in confirmado permanecem pendentes e não entram na campanha.
4. Em **Promoção**, escolha um grupo que a conta conectada acessa. O sistema apresenta mensagens observadas desse grupo; selecione uma promoção de texto. Mídias e documentos são identificados como não elegíveis neste MVP, para evitar encaminhamento parcial.
5. Informe o nome, revise região, conta, quantidade de contatos elegíveis e preview. Só então **Confirme e inicie**.
6. Use **Pausar**, **Continuar** e **Parar** no cartão do slot. O progresso, checkpoint e histórico vêm de PostgreSQL; `restart.bat` testa a reidratação de filas e não redispacha registros confirmados.

## Verificações

O smoke test executado por `start.bat` comprova PostgreSQL, Redis, `/health`, `/health/ready`, dashboard, proxy autenticado e 66 slots do banco. Uma conexão Baileys real exige intervenção humana no único ponto inevitável: **escaneie este QR Code**.

Para desenvolvimento, as validações locais são:

```powershell
npm --prefix orchestrator run typecheck
npm --prefix orchestrator test
npm run lint
npm test
```

Consulte [arquitetura](../docs/orchestrator-architecture.md) e [implantação em VPS](../docs/PRODUCTION_DEPLOYMENT.md) para detalhes de produção.
