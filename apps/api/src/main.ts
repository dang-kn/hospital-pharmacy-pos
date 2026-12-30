import 'reflect-metadata';
import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import express from 'express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import * as path from 'path';
import * as fs from 'fs';
import { AppModule } from './app.module';

export async function createConfiguredApp() {
  const server = express();
  const app = await NestFactory.create(AppModule, new ExpressAdapter(server), {
    logger: process.env.NODE_ENV === 'test' ? ['error', 'warn'] : ['log', 'error', 'warn'],
  });

  if (process.env.TRUST_PROXY === 'true') {
    server.set('trust proxy', 1);
  }

  app.use(
    helmet({
      contentSecurityPolicy: false,
    }),
  );
  app.use(cookieParser());

  const origin = process.env.APP_ORIGIN?.trim();
  if (origin) {
    app.enableCors({
      origin: origin.split(',').map((o) => o.trim()),
      credentials: true,
    });
  }

  // Serve built React PWA in standalone monolith mode when web dist exists
  const webDist = path.resolve(__dirname, '../../web/dist');
  if (fs.existsSync(webDist)) {
    server.use(express.static(webDist));
  }

  await app.init();

  if (fs.existsSync(webDist)) {
    server.use((req, res, next) => {
      if (req.method !== 'GET' || req.path.startsWith('/api')) return next();
      res.sendFile(path.join(webDist, 'index.html'));
    });
  }

  return app;
}

async function bootstrap() {
  const app = await createConfiguredApp();
  const port = Number(process.env.PORT || 3001);
  await app.listen(port, '0.0.0.0');
  // eslint-disable-next-line no-console
  console.log(`Hospital Pharmacy Platform running on http://localhost:${port}`);
}

if (require.main === module) {
  bootstrap();
}
