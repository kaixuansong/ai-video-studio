import { afterEach, expect, it, vi } from 'vitest'
import { createFrameTextBuffer } from '../frameTextBuffer'

afterEach(() => vi.useRealTimers())

it('同一帧合并，下一帧继续提交，不额外等待固定间隔', () => {
  vi.useFakeTimers()
  const append = vi.fn()
  const buffer = createFrameTextBuffer(append)
  buffer.push('一只')
  buffer.push('小狗')
  vi.advanceTimersToNextFrame()
  expect(append.mock.calls).toEqual([['一只小狗']])
  buffer.push('追')
  vi.advanceTimersToNextFrame()
  expect(append.mock.calls).toEqual([['一只小狗'], ['追']])
  buffer.push('球')
  vi.advanceTimersToNextFrame()
  expect(append.mock.calls).toEqual([['一只小狗'], ['追'], ['球']])
})

it('断流冲刷尾部，快照替换或离页取消待写内容', () => {
  vi.useFakeTimers()
  const append = vi.fn()
  const buffer = createFrameTextBuffer(append)
  buffer.push('断流前')
  buffer.flush()
  buffer.push('已被快照包含')
  buffer.reset()
  vi.advanceTimersToNextFrame()
  expect(append.mock.calls).toEqual([['断流前']])
})
