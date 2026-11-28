# NexoOps Studio

Versão comercial do NexoOps, a plataforma de atendimento e comunicação por WhatsApp que desenvolvi em dupla com João Matheus Borba e sigo mantendo. Ela nasceu de uma versão feita sob medida para um cliente ([nexoops-cliente](https://github.com/jardel-mateus/nexoops-cliente)) e depois virou um produto para vender para outras empresas.

## Demo online

**https://nexoops-demo.onrender.com** · abre direto, sem login, com dados fictícios

É o mesmo painel rodando com `NEXO_DEMO=1`: em vez de falar com o orquestrador (PostgreSQL, Redis, WhatsApp), as chamadas são respondidas por `app/lib/demo-api.ts` com contas, conversas, CRM, catálogo e pedidos inventados. Nada é enviado de verdade. Plano gratuito do Render: a primeira abertura pode levar uns 50 segundos.

## O que ela faz

- Várias contas de WhatsApp conectadas ao mesmo tempo, cada uma em uma sessão isolada (QR code pelo painel).
- Caixa de entrada unificada com conversas, respostas e notificações.
- Contatos com importação por CSV e controle de opt-in.
- Campanhas com fila de envio em lotes, pausa, retomada e checkpoint, sem reenviar para quem já recebeu.
- Módulos da Studio: CRM, catálogo de produtos (com importação), pedidos e vendas, painel de atendimento, produtividade e automações por conta.
- IA opcional para sugestão de respostas (desligada por padrão).

## Como está montado

```
Painel (Next.js / React)  ──>  Orquestrador (Node.js + TypeScript)
                                 ├─ PostgreSQL (Prisma)
                                 ├─ Redis + BullMQ (filas)
                                 └─ Baileys (uma sessão por conta)
```

- `app/`: painel web; `app/studio/` tem os módulos comerciais.
- `orchestrator/`: API, filas, sessões de WhatsApp e regras de negócio.
- `orchestrator/prisma/`: schema e migrations.
- `scripts/` e os `.bat`: instalação e operação no Windows com Docker.

## Rodando

Precisa de Docker Desktop.

```bash
cp .env.example .env
docker compose -f docker-compose.studio.yml up -d --build
```

No Windows: `install.bat` uma vez e depois `start-studio.bat`. O painel abre em `http://localhost:3000`.

## Minha parte de QA

Como venho da área de testes, boa parte do trabalho foi validar e caçar falha: reconexão de sessão, mensagens duplicadas, contatos com nome errado, fila que não podia reenviar depois de reiniciar. As anotações estão em [`docs/qa/`](docs/qa/), com a lista de bugs da pré-release 1.0.3 e as notas de patch.

Arquitetura detalhada: [`docs/orchestrator-architecture.md`](docs/orchestrator-architecture.md).

## Observações

- Desenvolvido com apoio de IA. Definição do produto, regras, testes e diagnóstico ficaram comigo.
- Este repositório é uma amostra. Nenhuma chave, senha ou sessão de WhatsApp real está versionada.

---
Jardel Mateus · [LinkedIn](https://linkedin.com/in/jardel-mateus-67a88a125)
