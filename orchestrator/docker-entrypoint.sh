#!/usr/bin/env sh
set -eu

attempt=0
until npx prisma migrate deploy; do
  attempt=$((attempt + 1))
  if [ "$attempt" -ge 30 ]; then
    echo "PostgreSQL não ficou disponível para aplicar migrations após 30 tentativas." >&2
    exit 1
  fi
  echo "Aguardando PostgreSQL para migrations ($attempt/30)..." >&2
  sleep 2
done

node dist/prisma/seed.js
exec node dist/main.js
