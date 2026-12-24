import { z } from 'zod'

export const authUserSchema = z.object({
  id: z.string().min(1),
  username: z.string().min(1),
  role: z.string().optional(),
  videoCredits: z.number().optional(),
})

export type AuthUser = z.infer<typeof authUserSchema>

const authResponseSchema = z.object({
  user: authUserSchema,
})

const meResponseSchema = z.object({
  user: authUserSchema.nullable(),
  registrationAllowed: z.boolean().optional(),
})

export type AuthSessionState = {
  user: AuthUser | null
  registrationAllowed: boolean
}

let unauthorizedHandler: (() => void) | null = null

export function setUnauthorizedHandler(handler: (() => void) | null) {
  unauthorizedHandler = handler
}

export function notifyUnauthorized() {
  unauthorizedHandler?.()
}

export async function authenticatedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const response = init === undefined ? await fetch(input) : await fetch(input, init)
  if (response.status === 401) notifyUnauthorized()
  return response
}

async function readErrorMessage(response: Response, fallback: string): Promise<string> {
  try {
    const data: unknown = await response.json()
    if (data && typeof data === 'object' && 'message' in data) {
      const msg = (data as { message?: unknown }).message
      if (typeof msg === 'string' && msg.trim()) return msg
      if (Array.isArray(msg) && typeof msg[0] === 'string') return msg[0]
    }
  } catch {
    // 非 JSON 报错体直接回退默认提示
  }
  return fallback
}

export async function fetchAuthSession(): Promise<AuthSessionState> {
  const response = await fetch('/api/auth/me')
  if (!response.ok) throw new Error('暂时无法确认登录状态')
  const parsed = meResponseSchema.safeParse(await response.json())
  if (!parsed.success) return { user: null, registrationAllowed: true }
  return {
    user: parsed.data.user,
    registrationAllowed: parsed.data.registrationAllowed ?? true,
  }
}

export async function fetchCurrentUser(): Promise<AuthUser | null> {
  return (await fetchAuthSession()).user
}

export async function loginAccount(username: string, password: string): Promise<AuthUser> {
  const response = await fetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  })
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, '登录失败，请检查用户名和密码'))
  }
  return authResponseSchema.parse(await response.json()).user
}

export async function registerAccount(username: string, password: string): Promise<AuthUser> {
  const response = await fetch('/api/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  })
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, '注册失败，请重试'))
  }
  return authResponseSchema.parse(await response.json()).user
}

export async function logoutAccount(): Promise<void> {
  const response = await fetch('/api/auth/logout', { method: 'POST' })
  if (!response.ok) throw new Error('退出登录失败，请重试')
}
