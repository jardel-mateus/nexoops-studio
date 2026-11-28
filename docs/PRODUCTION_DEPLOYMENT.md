# Implantação em Ubuntu Server/VPS

O Compose local e de VPS usa PostgreSQL, Redis, orquestrador e dashboard na mesma rede privada Docker. PostgreSQL e Redis não possuem `ports:` publicados; o orquestrador só é ligado em `127.0.0.1:3001` no modo local. Nunca exponha Redis, PostgreSQL ou a API Baileys na internet.

## Preparação

1. Instale Docker Engine e o plugin Docker Compose no Ubuntu.
2. Copie o repositório para uma conta administrativa não-root e execute `pwsh ./scripts/bootstrap-secrets.ps1` uma vez, ou crie `.env` com os mesmos campos de `.env.example` usando um gerenciador de segredos.
3. Proteja `.env`, `.runtime/` e `backups/` com permissões do usuário de operação. A `SESSION_ENCRYPTION_KEY` deve ser preservada em um cofre; perdê-la impossibilita ler credenciais Baileys já persistidas.
4. Execute `docker compose up -d --build`. O entrypoint do orquestrador aplica `prisma migrate deploy` e executa o seed idempotente antes de iniciar a API.

## HTTPS

Publique apenas o dashboard através de Caddy ou Nginx. O repositório inclui `docker-compose.production.yml` e `deploy/Caddyfile`; com domínio definido no `.env`, execute:

```bash
docker compose -f docker-compose.yml -f docker-compose.production.yml up -d --build
```

O Caddy usa a rede privada Docker para alcançar `dashboard:3000`. Exemplo equivalente de Caddy externo (`/etc/caddy/Caddyfile`):

```caddy
painel.exemplo.com {
  reverse_proxy 127.0.0.1:3000
}
```

O Caddy obtém e renova TLS automaticamente. Use firewall para permitir somente 80/443 externos e acesso SSH administrativo. Não publique a porta 3001 fora do host; healthchecks e proxy usam a rede interna.

## Operação e recuperação

- `docker compose ps` mostra estado e healthchecks.
- `docker compose logs -f orchestrator` mostra logs técnicos sem incluir auth state.
- `docker compose restart orchestrator` testa recuperação: campanhas `RUNNING` são reidratadas, checkpoints são preservados e registros `SENT` não são redistribuídos. Estados ambíguos ficam `UNKNOWN` para revisão humana.
- Use `backup.bat` no Windows ou a lógica equivalente do `scripts/backup.ps1` para gerar dump PostgreSQL e cópia privada da configuração. Para restaurar, interrompa os serviços, restaure `postgres.sql` com `psql` no container e restaure o `.env` privado que contém a chave de cifragem correspondente.

## Primeiro acesso e conexão

A senha administrativa inicial local fica em `.runtime/initial-admin-password.txt` e não é versionada. Faça login no dashboard, abra um slot, clique em **Conectar WhatsApp** e escaneie o QR mostrado. Depois selecione o grupo de promoções, escolha uma mensagem de texto, cadastre somente contatos com consentimento válido e confirme a operação. Mídia/documentos são exibidos como não elegíveis no MVP para evitar encaminhamento incompleto.
