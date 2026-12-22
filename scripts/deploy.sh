#!/usr/bin/env bash
# Instala, compila e reinicia o gateway e registra os webhooks a partir do que está versionado.
# Rode depois de `git pull --ff-only`: este script não atualiza o repositório, porque o bash lê o arquivo enquanto o executa.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

# A política `allowScripts` do package.json só vale a partir do npm 11.16; antes disso o npm a ignora e roda todos os scripts.
npm_version="$(npm -v)"
node -e 'const [a, b] = process.argv[1].split(".").map(Number); process.exit(a > 11 || (a === 11 && b >= 16) ? 0 : 1)' "$npm_version" \
  || { echo "npm $npm_version é antigo: o deploy exige npm 11.16 ou mais novo (npm install -g npm@11)." >&2; exit 1; }

# --include=dev: o build precisa do typescript, mesmo se NODE_ENV=production estiver exportado.
npm ci --include=dev --no-audit --no-fund
npm run build
pm2 restart bot-gateway --update-env
npm run webhooks:set
