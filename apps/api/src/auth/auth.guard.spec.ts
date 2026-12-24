import { UnauthorizedException, type ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';
import { AUTH_COOKIE_NAME } from './auth-crypto.js';
import { AuthGuard, type AuthenticatedRequest } from './auth.guard.js';
import type { AuthService } from './auth.service.js';

function createContext(request: Partial<AuthenticatedRequest>): ExecutionContext {
  return {
    getHandler: () => (() => undefined),
    getClass: () => class Dummy {},
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

describe('AuthGuard', () => {
  it('allows @Public routes without token', async () => {
    const reflector = { getAllAndOverride: vi.fn().mockReturnValue(true) } as unknown as Reflector;
    const authService = { resolveToken: vi.fn() } as unknown as AuthService;
    const guard = new AuthGuard(reflector, authService);

    await expect(guard.canActivate(createContext({ headers: {} }))).resolves.toBe(true);
    expect(authService.resolveToken).not.toHaveBeenCalled();
  });

  it('authenticates valid HttpOnly cookie and attaches req.user', async () => {
    const reflector = { getAllAndOverride: vi.fn().mockReturnValue(false) } as unknown as Reflector;
    const authService = {
      resolveToken: vi.fn().mockResolvedValue({ id: 'u1', username: 'alice' }),
    } as unknown as AuthService;
    const guard = new AuthGuard(reflector, authService);
    const req: Partial<AuthenticatedRequest> = { headers: { cookie: `foo=bar; ${AUTH_COOKIE_NAME}=jwt-token` } };

    await expect(guard.canActivate(createContext(req))).resolves.toBe(true);
    expect(authService.resolveToken).toHaveBeenCalledWith('jwt-token');
    expect(req.user).toEqual({ id: 'u1', username: 'alice' });
  });

  it('rejects protected route with 401 when cookie is missing or invalid', async () => {
    const reflector = { getAllAndOverride: vi.fn().mockReturnValue(false) } as unknown as Reflector;
    const authService = { resolveToken: vi.fn().mockResolvedValue(null) } as unknown as AuthService;
    const guard = new AuthGuard(reflector, authService);

    await expect(guard.canActivate(createContext({ headers: {} }))).rejects.toThrow(UnauthorizedException);
  });
});
