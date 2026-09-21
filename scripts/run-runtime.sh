#!/bin/sh
set -eu

# Vault supplies credentials and endpoints. Deployment modes are owned by the
# release, so an old smoke-test flag in Vault cannot silently select a mock.
. /vault/secrets/config
export NODE_ENV=production AGENT_MODE=ws EMBEDDING_PROVIDER=gigachat
export NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt
export THIRD_PARTY_WS_URL="${THIRD_PARTY_WS_URL:-ws://agent-bench-factory:8000/ws/interviewer}"
: "${THIRD_PARTY_API_KEY:?Set THIRD_PARTY_API_KEY in Vault}"
: "${GIGACHAT_CREDENTIALS:?Set GIGACHAT_CREDENTIALS in Vault}"

npm run prisma:migrate:deploy
case "${1:-serve}" in
  sync) exec npm run search:sync:prod ;;
  serve) exec npm run start:prod ;;
  *) echo 'Expected serve or sync' >&2; exit 2 ;;
esac
