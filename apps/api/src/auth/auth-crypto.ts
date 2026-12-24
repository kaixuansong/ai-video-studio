import { createHmac, randomBytes, scrypt, scryptSync, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
const deriveAsync = promisify(scrypt);

export async function hashPasswordAsync(password: string): Promise<string> {
  const salt = randomBytes(16).toString('hex');
  const derived = await deriveAsync(password, salt, 64) as Buffer;
  return `scrypt$${salt}$${derived.toString('hex')}`;
}
export async function verifyPasswordAsync(password: string, hash: string): Promise<boolean> {
  const [kind, salt, hex] = hash.split('$');
  if (kind !== 'scrypt' || !salt || !hex || !/^[a-f0-9]{128}$/.test(hex)) return false;
  const actual = await deriveAsync(password, salt, 64) as Buffer;
  return timingSafeEqual(actual, Buffer.from(hex, 'hex'));
}

export const AUTH_COOKIE_NAME = 'ai_video_studio_token';
export const AUTH_TOKEN_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;

export type AuthTokenPayload = {
  sub: string;
  username: string;
  iat: number;
  exp: number;
  version?: number;
};

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const expected = Buffer.from(expectedHex, 'hex');
  const actual = scryptSync(password, salt, expected.length);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input).toString('base64url');
}

function base64UrlDecode(input: string): string {
  return Buffer.from(input, 'base64url').toString('utf8');
}

export function signJwt(
  payload: { sub: string; username: string; version?: number },
  secret: string,
  maxAgeSeconds = AUTH_TOKEN_MAX_AGE_SECONDS,
  nowSeconds = Math.floor(Date.now() / 1000),
): string {
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = base64UrlEncode(
    JSON.stringify({
      sub: payload.sub,
      version: payload.version ?? 0,
      username: payload.username,
      iat: nowSeconds,
      exp: nowSeconds + maxAgeSeconds,
    } satisfies AuthTokenPayload),
  );
  const signature = createHmac('sha256', secret)
    .update(`${header}.${body}`)
    .digest('base64url');
  return `${header}.${body}.${signature}`;
}

export function verifyJwt(
  token: string,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): AuthTokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [headerPart, bodyPart, sigPart] = parts;
  if (!headerPart || !bodyPart || !sigPart) return null;

  const expectedSig = createHmac('sha256', secret)
    .update(`${headerPart}.${bodyPart}`)
    .digest();
  let actualSig: Buffer;
  try {
    actualSig = Buffer.from(sigPart, 'base64url');
  } catch {
    return null;
  }
  if (actualSig.length !== expectedSig.length || !timingSafeEqual(actualSig, expectedSig)) {
    return null;
  }

  try {
    const header = JSON.parse(base64UrlDecode(headerPart)) as Record<string, unknown>;
    if (header.alg !== 'HS256' || header.typ !== 'JWT') return null;
    const payload = JSON.parse(base64UrlDecode(bodyPart)) as Record<string, unknown>;
    if (
      typeof payload.sub !== 'string' ||
      !payload.sub ||
      typeof payload.username !== 'string' ||
      !payload.username ||
      typeof payload.iat !== 'number' ||
      typeof payload.exp !== 'number'
    ) {
      return null;
    }
    if (payload.exp <= nowSeconds) return null;
    return {
      sub: payload.sub,
      username: payload.username,
      iat: payload.iat,
      exp: payload.exp,
      version: typeof payload.version === 'number' ? payload.version : 0,
    };
  } catch {
    return null;
  }
}

export function parseCookie(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const eqIndex = part.indexOf('=');
    if (eqIndex < 0) continue;
    const key = part.slice(0, eqIndex).trim();
    if (key !== name) continue;
    const rawValue = part.slice(eqIndex + 1).trim();
    try {
      return decodeURIComponent(rawValue);
    } catch {
      return rawValue;
    }
  }
  return null;
}

export function serializeAuthCookie(token: string, maxAgeSeconds: number, secure: boolean): string {
  const parts = [
    `${AUTH_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}
