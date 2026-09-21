FROM registry.sberdevices.ru/rndml/devops/dockerfiles/nodejs-runtime-24:24.13

WORKDIR /app

ENV NODE_ENV=production

COPY . .

CMD ["sh", "scripts/run-runtime.sh", "serve"]
