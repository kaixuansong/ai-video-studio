import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useAuthStore } from '../auth'
import { useCreationDraftStore } from '../creationDraft'
import { useCreationHistoryStore } from '../creationHistory'
import { useVideoTasksStore } from '../videoTasks'

describe('useAuthStore', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('loads current user once via /api/auth/me and deduplicates concurrent init calls', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ user: { id: 'u1', username: 'alice' } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const auth = useAuthStore()
    const [first, second] = await Promise.all([auth.ensureInitialized(), auth.ensureInitialized()])

    expect(first).toEqual({ id: 'u1', username: 'alice' })
    expect(second).toEqual({ id: 'u1', username: 'alice' })
    expect(auth.isAuthenticated).toBe(true)
    expect(auth.registrationAllowed).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('tracks registrationAllowed flag from /api/auth/me', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ user: null, registrationAllowed: false }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const auth = useAuthStore()
    await auth.ensureInitialized()

    expect(auth.user).toBeNull()
    expect(auth.registrationAllowed).toBe(false)
  })

  it('clears history, draft, and stops video task subscriptions on logout', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const auth = useAuthStore()
    auth.user = { id: 'u1', username: 'alice' }
    auth.initialized = true

    const history = useCreationHistoryStore()
    history.conversations = [{ id: 'c1', title: 'test', updatedAt: '2026-12-18T00:00:00Z' }]
    history.activeConversationId = 'c1'

    const draft = useCreationDraftStore()
    draft.saveDraft({ prompt: 'draft', mode: 'agent', image: null, ratio: '16:9' })

    const tasks = useVideoTasksStore()
    const stopAllSpy = vi.spyOn(tasks, 'reset')

    await auth.logout()

    expect(auth.user).toBeNull()
    expect(auth.isAuthenticated).toBe(false)
    expect(history.conversations).toEqual([])
    expect(history.activeConversationId).toBeNull()
    expect(draft.takeDraft()).toBeNull()
    expect(stopAllSpy).toHaveBeenCalledOnce()
  })
})
