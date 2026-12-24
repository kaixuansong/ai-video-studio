import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';

function configureTrustProxy(app: NestExpressApplication) {
  const raw = process.env.TRUST_PROXY?.trim();
  if (!raw || raw === 'false' || raw === '0') return;
  if (raw === 'true') {
    app.set('trust proxy', true);
    return;
  }
  if (/^\d+$/.test(raw)) {
    app.set('trust proxy', Number(raw));
    return;
  }
  app.set('trust proxy', raw);
}

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  if (process.env.NODE_ENV === 'production' &&
      ((process.env.AUTH_JWT_SECRET?.length ?? 0) < 32 || !process.env.PUBLIC_ORIGIN?.startsWith('https://'))) {
    throw new Error('生产环境需配置随机 AUTH_JWT_SECRET 和 HTTPS PUBLIC_ORIGIN');
  }

  configureTrustProxy(app);
  app.disable('x-powered-by');
  app.use((_req: unknown, res: { setHeader(name: string, value: string): void }, next: () => void) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });
  app.enableShutdownHooks();
  app.enableCors({
    origin: process.env.PUBLIC_ORIGIN || 'http://localhost:5173',
    credentials: true,
  });

  await app.listen(process.env.PORT ?? 3000);
}
await bootstrap();
