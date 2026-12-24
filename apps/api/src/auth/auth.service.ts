import {
  BadRequestException,
  ConflictException,
  Injectable,
  UnauthorizedException,
  HttpException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  AUTH_TOKEN_MAX_AGE_SECONDS,
  hashPasswordAsync,
  signJwt,
  verifyJwt,
  verifyPasswordAsync,
} from './auth-crypto.js';

export type AuthUser = {
  id: string;
  username: string;
  role?: string;
  videoCredits?: number;
};

const USERNAME_PATTERN = /^[\u4e00-\u9fa5a-zA-Z0-9_-]{3,24}$/;
const DEFAULT_DEV_SECRET = 'ai-video-studio-local-dev-jwt-secret';

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  private getJwtSecret(): string {
    const configured = this.config.get<string>('AUTH_JWT_SECRET')?.trim();
    if (configured && (process.env.NODE_ENV !== 'production' || configured.length >= 32)) return configured;
    if (process.env.NODE_ENV === 'production') throw new Error('生产环境必须配置 AUTH_JWT_SECRET（至少32字节随机值）');
    return DEFAULT_DEV_SECRET;
  }

  private normalizeCredentials(body: unknown): { username: string; password: string } {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new BadRequestException('请输入用户名和密码');
    }
    const record = body as Record<string, unknown>;
    const username = typeof record.username === 'string' ? record.username.trim() : '';
    const password = typeof record.password === 'string' ? record.password : '';
    if (!USERNAME_PATTERN.test(username)) {
      throw new BadRequestException('用户名须为 3～24 位中英文、数字、下划线或短横线');
    }
    if (password.length < 6 || password.length > 64) {
      throw new BadRequestException('密码长度须为 6～64 位');
    }
    return { username, password };
  }

  isRegistrationAllowed(): boolean {
    return process.env.NODE_ENV !== 'production' || this.config.get('ALLOW_REGISTRATION') === 'true';
  }

  async register(body: unknown): Promise<{ user: AuthUser; token: string }> {
    if (!this.isRegistrationAllowed()) {
      throw new HttpException('注册暂未开放，请联系管理员', 403);
    }
    const { username, password } = this.normalizeCredentials(body);
    const existing = await this.prisma.user.findUnique({ where: { username } });
    if (existing) {
      throw new ConflictException('该用户名已被注册');
    }
    const created = await this.prisma.user.create({
      data: {
        username,
        passwordHash: await hashPasswordAsync(password),
      },
      select: { id: true, username: true },
    }).catch((error: unknown) => {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'P2002') {
        throw new ConflictException('该用户名已被注册');
      }
      throw error;
    });
    const token = signJwt(
      { sub: created.id, username: created.username },
      this.getJwtSecret(),
      AUTH_TOKEN_MAX_AGE_SECONDS,
    );
    return { user: created, token };
  }

  async login(body: unknown): Promise<{ user: AuthUser; token: string }> {
    const { username, password } = this.normalizeCredentials(body);
    const user = await this.prisma.user.findUnique({ where: { username } });
    if (!user || !await verifyPasswordAsync(password, user.passwordHash)) {
      throw new UnauthorizedException('用户名或密码错误');
    }
    const token = signJwt(
      { sub: user.id, username: user.username, version: user.sessionVersion },
      this.getJwtSecret(),
      AUTH_TOKEN_MAX_AGE_SECONDS,
    );
    return { user: { id: user.id, username: user.username }, token };
  }

  async resolveToken(token: string | null | undefined): Promise<AuthUser | null> {
    if (!token) return null;
    const payload = verifyJwt(token, this.getJwtSecret());
    if (!payload) return null;
    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      select: { id: true, username: true, sessionVersion: true, role: true, videoCredits: true },
    });
    if (!user || (payload.version ?? 0) !== (user.sessionVersion ?? 0)) return null;
    return { id: user.id, username: user.username, role: user.role, videoCredits: user.videoCredits };
  }

  async revoke(token: string | null) {
    const user = await this.resolveToken(token);
    if (user) await this.prisma.user.update({ where: { id: user.id }, data: { sessionVersion: { increment: 1 } } });
  }

  async limitAttempt(ip: string, action: string) {
    const window = Math.floor(Date.now() / 3_600_000);
    const id = action + ':' + ip.slice(0, 80) + ':' + window;
    await this.prisma.$executeRaw`INSERT INTO auth_limits (id, attempts) VALUES (${id}, 1)
      ON DUPLICATE KEY UPDATE attempts = attempts + 1`;
    const record = await this.prisma.authLimit.findUniqueOrThrow({ where: { id } });
    if (record.attempts > (action === 'register' ? 3 : 20)) throw new HttpException('操作过于频繁，请稍后重试', 429);
  }
}
