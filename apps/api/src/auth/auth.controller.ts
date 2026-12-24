import { Body, Controller, Get, HttpCode, HttpStatus, Post, Req, Res, ForbiddenException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AUTH_TOKEN_MAX_AGE_SECONDS, serializeAuthCookie } from './auth-crypto.js';
import { extractAuthToken } from './auth.guard.js';
import { AuthService } from './auth.service.js';
import { Public } from './public.decorator.js';

function isSecureCookie(_request: Request): boolean {
  return process.env.NODE_ENV === 'production';
}

function checkOrigin(req: Request) {
  if (process.env.NODE_ENV === 'production' && req.headers.origin !== process.env.PUBLIC_ORIGIN) {
    throw new ForbiddenException('登录请求来源不受信任');
  }
}

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Public()
  @Post('register')
  @HttpCode(HttpStatus.CREATED)
  async register(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    checkOrigin(req);
    await this.authService.limitAttempt(req.ip ?? 'unknown', 'register');
    const { user, token } = await this.authService.register(body);
    res.setHeader('Set-Cookie', serializeAuthCookie(token, AUTH_TOKEN_MAX_AGE_SECONDS, isSecureCookie(req)));
    return { user };
  }

  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    checkOrigin(req);
    await this.authService.limitAttempt(req.ip ?? 'unknown', 'login');
    const { user, token } = await this.authService.login(body);
    res.setHeader('Set-Cookie', serializeAuthCookie(token, AUTH_TOKEN_MAX_AGE_SECONDS, isSecureCookie(req)));
    return { user };
  }

  @Public()
  @Post('logout')
  @HttpCode(HttpStatus.OK)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    checkOrigin(req);
    await this.authService.revoke(extractAuthToken(req));
    res.setHeader('Set-Cookie', serializeAuthCookie('', 0, isSecureCookie(req)));
    return { ok: true };
  }

  @Public()
  @Get('me')
  async me(@Req() req: Request) {
    const user = await this.authService.resolveToken(extractAuthToken(req));
    return { user, registrationAllowed: this.authService.isRegistrationAllowed() };
  }
}
