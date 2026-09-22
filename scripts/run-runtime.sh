#!/bin/sh
set -eu

case "${1:-serve}" in
  serve|sync) ;;
  *) echo 'Expected serve or sync' >&2; exit 2 ;;
esac

# Vault supplies credentials and endpoints. Deployment modes are owned by the
# release, so an old smoke-test flag in Vault cannot silently select a mock.
. /vault/secrets/config
export NODE_ENV=production AGENT_MODE=ws
export NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt
export THIRD_PARTY_WS_URL="${THIRD_PARTY_WS_URL:-ws://agent-bench-factory:8000/ws/interviewer}"
: "${THIRD_PARTY_API_KEY:?Set THIRD_PARTY_API_KEY in Vault}"

npm run prisma:migrate:deploy
# Run in both modes: the Docker default also works without an init container.
# Import errors are fatal; embeddings can recover after the API has started.
npm run catalog:sync:prod
case "${1:-serve}" in
  sync)
    npm run search:sync:prod || echo "Embedding index unavailable; starting with text search" >&2
    ;;
  serve) exec npm run start:prod ;;
esac
