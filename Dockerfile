FROM registry.sberdevices.ru/rndml/devops/dockerfiles/nodejs-runtime-24:24.13

WORKDIR /app

COPY . .

CMD ["sh", "-c", "npm run prisma:migrate:deploy && npm run start:prod"]
