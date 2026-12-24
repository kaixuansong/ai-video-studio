import { BadRequestException, ConflictException, UnauthorizedException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../prisma/prisma.service.js';
import { hashPassword, signJwt, verifyJwt } from './auth-crypto.js';
import { AuthService } from './auth.service.js';

describe('AuthService', () => {
  let service: AuthService;
  let findUnique: ReturnType<typeof vi.fn>;
  let create: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    findUnique = vi.fn();
    create = vi.fn();
    const prisma = { user: { findUnique, create } } as unknown as PrismaService;
    const config = { get: vi.fn((key: string) => (key === 'AUTH_JWT_SECRET' ? 'test-secret' : undefined)) } as unknown as ConfigService;
    service = new AuthService(prisma, config);
  });

  it('registers a new user with scrypt password hash and returns valid JWT', async () => {
    findUnique.mockResolvedValueOnce(null);
    create.mockImplementationOnce(async ({ data }: { data: { username: string; passwordHash: string } }) => ({
      id: 'user-1',
      username: data.username,
    }));

    const result = await service.register({ username: 'tester_01', password: 'password123' });

    expect(result.user).toEqual({ id: 'user-1', username: 'tester_01' });
    const createdArgs = create.mock.calls[0]![0] as { data: { passwordHash: string } };
    expect(createdArgs.data.passwordHash.startsWith('scrypt$')).toBe(true);
    expect(createdArgs.data.passwordHash).not.toContain('password123');
    const payload = verifyJwt(result.token, 'test-secret');
    expect(payload?.sub).toBe('user-1');
    expect(payload?.username).toBe('tester_01');
  });

  it('rejects duplicate username on register', async () => {
    findUnique.mockResolvedValueOnce({ id: 'user-1', username: 'tester_01' });
    await expect(service.register({ username: 'tester_01', password: 'password123' })).rejects.toThrow(ConflictException);
  });

  it('rejects invalid username or short password', async () => {
    await expect(service.register({ username: 'a', password: 'password123' })).rejects.toThrow(BadRequestException);
    await expect(service.register({ username: 'valid_user', password: '123' })).rejects.toThrow(BadRequestException);
  });

  it('logs in with valid credentials and rejects wrong password', async () => {
    const stored = { id: 'user-1', username: 'tester_01', passwordHash: hashPassword('secret123') };
    findUnique.mockResolvedValue(stored);

    const ok = await service.login({ username: 'tester_01', password: 'secret123' });
    expect(ok.user).toEqual({ id: 'user-1', username: 'tester_01' });

    await expect(service.login({ username: 'tester_01', password: 'wrong-password' })).rejects.toThrow(UnauthorizedException);
  });

  it('resolves valid JWT and returns null for expired or tampered token', async () => {
    findUnique.mockResolvedValue({ id: 'user-1', username: 'tester_01' });
    const validToken = signJwt({ sub: 'user-1', username: 'tester_01' }, 'test-secret', 60);
    await expect(service.resolveToken(validToken)).resolves.toEqual({ id: 'user-1', username: 'tester_01' });

    const expiredToken = signJwt({ sub: 'user-1', username: 'tester_01' }, 'test-secret', -10);
    await expect(service.resolveToken(expiredToken)).resolves.toBeNull();
    await expect(service.resolveToken(`${validToken}tamper`)).resolves.toBeNull();
  });
  it('退出后已签发的旧凭据不可继续使用', async () => {
    findUnique.mockResolvedValue({ id: 'user-1', username: 'tester_01', sessionVersion: 2 });
    const token = signJwt({ sub: 'user-1', username: 'tester_01', version: 1 }, 'test-secret', 60);
    await expect(service.resolveToken(token)).resolves.toBeNull();
  });

  it('reports registrationAllowed according to NODE_ENV and ALLOW_REGISTRATION', () => {
    const prevEnv = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'production';
      expect(service.isRegistrationAllowed()).toBe(false);

      const allowConfig = { get: vi.fn((key: string) => (key === 'ALLOW_REGISTRATION' ? 'true' : undefined)) } as unknown as ConfigService;
      const allowService = new AuthService({} as PrismaService, allowConfig);
      expect(allowService.isRegistrationAllowed()).toBe(true);
    } finally {
      process.env.NODE_ENV = prevEnv;
    }
  });
});
