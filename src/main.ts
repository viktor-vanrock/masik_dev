import { ConsoleLogger, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { OriginGatedIoAdapter } from './common/adapters/originGatedIo.adapter';
import { assertEnvConfig } from './configs/assertEnvConfig';
import { assertOriginConfig } from './configs/assertOriginConfig';
import { swaggerConfig } from './configs/swagger.config';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: new ConsoleLogger({ colors: true }),
  });

  app.set('query parser', 'extended');
  app.setGlobalPrefix('api');
  // Validated Inventor batches may exceed Express' 100 KiB default.
  app.useBodyParser('json', { limit: '7mb' });

  app.useGlobalPipes(new ValidationPipe({
    whitelist: true,
    transform: true,
  }));

  app.enableShutdownHooks();

  const documentFactory = () => SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup('api', app, documentFactory);

  const configService = app.get(ConfigService);
  assertEnvConfig(configService);
  assertOriginConfig(configService);
  app.useWebSocketAdapter(new OriginGatedIoAdapter(app));

  await app.listen(process.env.PORT ?? 3000);
}
void bootstrap();
