import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import EditorFirstFrame from '../EditorFirstFrame.vue'
import { uploadCreationImage } from '@/shared/api/assets'

vi.mock('@/shared/api/assets', async original => ({
  ...await original<typeof import('@/shared/api/assets')>(), uploadCreationImage: vi.fn(),
}))
let wrapper: VueWrapper
beforeEach(() => {
  vi.mocked(uploadCreationImage).mockReset().mockResolvedValue({ id: 'image-a' })
  vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:local'), revokeObjectURL: vi.fn() })
  wrapper = mount(EditorFirstFrame, { props: { modelValue: null, disabled: false } })
})
afterEach(() => { wrapper.unmount(); vi.unstubAllGlobals() })
async function select(file = new File(['image'], '小狗.png', { type: 'image/png' })) {
  Object.defineProperty(wrapper.get('input').element, 'files', { configurable: true, value: [file] })
  await wrapper.get('input').trigger('change')
}
async function loaded(width = 800, height = 600) {
  Object.defineProperties(wrapper.get('img').element, {
    naturalWidth: { configurable: true, value: width }, naturalHeight: { configurable: true, value: height },
  })
  await wrapper.get('img').trigger('load'); await flushPromises()
}
describe('编辑器首帧上传', () => {
  it('先展示并校验图片再上传，回显不重复上传；移除释放本地地址', async () => {
    await select()
    expect(wrapper.get('img').attributes('src')).toBe('blob:local')
    expect(uploadCreationImage).not.toHaveBeenCalled()
    expect(wrapper.emitted('blocked')).toEqual([[false], [true]])
    await loaded()
    expect(uploadCreationImage).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('update:modelValue')).toEqual([[null], ['image-a']])
    await wrapper.setProps({ modelValue: 'image-a' })
    await loaded()
    expect(uploadCreationImage).toHaveBeenCalledTimes(1)
    await wrapper.findAll('button')[1]!.trigger('click')
    expect(wrapper.emitted('update:modelValue')!.slice(-1)).toEqual([[null]])
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:local')
  })
  it('非法格式、尺寸或读取失败阻止提交，不上传或降级为无图生成', async () => {
    await select(new File(['x'], 'bad.gif', { type: 'image/gif' }))
    expect(wrapper.text()).toContain('JPG')
    expect(wrapper.emitted('blocked')!.slice(-1)).toEqual([[true]])
    await select(); await loaded(100, 100)
    expect(wrapper.text()).toContain('300～6000')
    expect(uploadCreationImage).not.toHaveBeenCalled()
    await select(); await wrapper.get('img').trigger('error')
    expect(wrapper.text()).toContain('无法读取')
    expect(wrapper.emitted('blocked')!.slice(-1)).toEqual([[true]])
  })
  it('移除或外部换来源取消上传，迟到结果不能恢复旧图；上传失败可替换', async () => {
    let finish!: (asset: { id: string }) => void
    vi.mocked(uploadCreationImage).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    await select(); await loaded()
    const signal = vi.mocked(uploadCreationImage).mock.calls[0]![1]!
    await wrapper.setProps({ modelValue: 'saved-source' })
    expect(signal.aborted).toBe(true)
    finish({ id: 'late-image' }); await flushPromises()
    expect(wrapper.emitted('update:modelValue')).toEqual([[null]])
    expect(wrapper.get('img').attributes('src')).toBe('/api/assets/saved-source/file')
    vi.mocked(uploadCreationImage).mockRejectedValueOnce(new Error('上传中断'))
    await select(); await loaded()
    expect(wrapper.text()).toContain('上传中断')
    expect(wrapper.emitted('blocked')!.slice(-1)).toEqual([[true]])
    expect(uploadCreationImage).toHaveBeenCalledTimes(2)
  })
})
