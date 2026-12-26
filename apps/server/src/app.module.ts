import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { LoggerModule } from 'nestjs-pino';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerModule } from '@nestjs/throttler';
import type { FastifyRequest } from 'fastify';
import { PrismaModule } from './modules/prisma/prisma.module';
import { RedisModule } from './modules/redis/redis.module';
import { ShareModule } from './modules/share/share.module';
import { YoutubeModule } from './modules/youtube/youtube.module';
import { YOUTUBE_PROXY_ENABLED } from './features';
import { HealthController } from './health.controller';
import { visitorKey } from './visitor-key';

const isDev = process.env.NODE_ENV !== 'production';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    LoggerModule.forRoot({
      pinoHttp: {
        transport: isDev ? { target: 'pino-pretty', options: { colorize: true } } : undefined,
        level: process.env.LOG_LEVEL ?? 'info',
        // Request logs carry every header; the API key must never land in them.
        redact: ['req.headers["x-shiranami-key"]'],
      },
    }),
    ScheduleModule.forRoot(),
    ThrottlerModule.forRoot({
      throttlers: [{ name: 'default', ttl: 60000, limit: 100 }],
      // The desktop app shows this text as it is.
      errorMessage: 'Too many requests. Try again in a minute.',
      getTracker: req => visitorKey(req as FastifyRequest),
    }),
    PrismaModule,
    RedisModule,
    ShareModule,
    // Switched by ./features. Mounting it here rather than commenting out the
    // import keeps the module type-checked, linted and buildable either way.
    ...(YOUTUBE_PROXY_ENABLED ? [YoutubeModule] : []),
  ],
  controllers: [HealthController],
})
export class AppModule {}
