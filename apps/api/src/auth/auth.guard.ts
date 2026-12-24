import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
  ForbiddenException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { AUTH_COOKIE_NAME, parseCookie } from './auth-crypto.js';
import { AuthService, type AuthUser } from './auth.service.js';
import { IS_PUBLIC_KEY } from './public.decorator.js';

export type AuthenticatedRequest = Request & { user?: AuthUser };

export function extractAuthToken(request: Request): string | null {
  const cookieToken = parseCookie(request.headers.cookie, AUTH_COOKIE_NAME);
  if (cookieToken) return cookieToken;
  const authorization = request.headers.authorization;
  if (typeof authorization === 'string' && authorization.startsWith('Bearer ')) {
    const bearer = authorization.slice(7).trim();
    if (bearer) return bearer;
  }
  return null;
}

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly authService: AuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const token = extractAuthToken(request);
    const user = await this.authService.resolveToken(token);
    if (!user) {
      throw new UnauthorizedException('登录状态已失效，请重新登录');
    }
    request.user = user;
    if (process.env.NODE_ENV === 'production' && !['GET', 'HEAD', 'OPTIONS'].includes(request.method) &&
        request.headers.cookie && request.headers.origin !== process.env.PUBLIC_ORIGIN) {
      throw new ForbiddenException('请求来源不受信任');
    }
    return true;
  }
}
