import { expect, it } from 'vitest'
import { ref } from 'vue'
import { copyEditorState, useEditorHistory, type EditorState } from '../useEditorHistory'

function open() {
  const state = ref<EditorState>({ assets: [{ id: 'a', name: '素材A', duration: 5 }],
    clips: [{ id: 'c', assetId: 'a', sourceStart: 0, sourceEnd: 5 }], selectedClipId: 'c', subtitles: [], audioClips: [] })
  let revision = 0
  const flags: Array<boolean | undefined> = []
  const history = useEditorHistory(state, (snapshot, preserveAgent) => {
    // 页面应用时复制，不让正式状态与历史记录共用可修改对象。
    state.value = copyEditorState(snapshot)
    revision++
    flags.push(preserveAgent)
  })
  return { state, history, flags, getRevision: () => revision }
}

it('一次提交记录完整工程，输入和后续元数据修改不污染历史', () => {
  const { state, history, getRevision } = open()
  const next = copyEditorState(state.value)
  next.clips[0]!.sourceStart = 1
  next.subtitles.push({ id: 's', text: '字幕', start: 0, end: 2, fontSize: 36, color: '#ffffff' })
  next.audioClips.push({ id: 'm', assetId: 'music', name: '音乐', duration: 5, start: 0, sourceStart: 1, sourceEnd: 3, volume: .5 })
  history.commit(next)
  next.subtitles[0]!.text = '修改调用方草稿'
  state.value.assets[0]!.duration = 6
  history.undo()
  expect(state.value.clips[0]!.sourceStart).toBe(0)
  expect(state.value.subtitles).toEqual([])
  expect(state.value.audioClips).toEqual([])
  history.redo()
  expect(state.value.assets[0]!.duration).toBe(5)
  expect(state.value.subtitles[0]!.text).toBe('字幕')
  expect(state.value.audioClips[0]!.volume).toBe(.5)
  expect(getRevision()).toBe(3) // 撤销重做也是新的状态变化，版本不回退。
})

it('撤销后新编辑清空重做，AI组合操作可保留当前建议回执', () => {
  const { state, history, flags } = open()
  const first = copyEditorState(state.value)
  first.clips[0]!.sourceStart = 1
  history.commit(first)
  history.undo()
  expect(history.canRedo.value).toBe(true)
  const combined = copyEditorState(state.value)
  combined.clips[0]!.sourceEnd = 3
  combined.subtitles.push({ id: 's', text: '组合字幕', start: 0, end: 1, fontSize: 36, color: '#ffffff' })
  history.commit(combined, true)
  expect(flags[flags.length - 1]).toBe(true)
  expect(history.canRedo.value).toBe(false)
  history.undo()
  expect(state.value.clips[0]!.sourceEnd).toBe(5)
  expect(state.value.subtitles).toEqual([])
})

it('清空历史不修改工程，空栈撤销重做不触发页面应用', () => {
  const { state, history, getRevision } = open()
  const next = copyEditorState(state.value)
  next.clips = []; next.selectedClipId = null
  history.commit(next)
  history.clear()
  history.undo(); history.redo()
  expect(state.value.clips).toEqual([])
  expect(history.canUndo.value).toBe(false)
  expect(history.canRedo.value).toBe(false)
  expect(getRevision()).toBe(1)
})
