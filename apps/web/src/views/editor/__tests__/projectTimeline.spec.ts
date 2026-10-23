import { describe, expect, it } from 'vitest'
import {
  buildProjectClips,
  getProjectTime,
  locateProjectTime,
  type SourceClip,
} from '../projectTimeline'

// 全部为时间数据，不下载文件、不解码，也不调用模型。
function sourceClip(id: string, start: number, end: number): SourceClip {
  return { id, assetId: 'asset-1', sourceStart: start, sourceEnd: end }
}

const gapClips = () => buildProjectClips([
  sourceClip('a', 0, 2),
  sourceClip('b', 3, 5),
])

describe('buildProjectClips：保留范围派生成片位置', () => {
  it('空项目没有片段', () => {
    expect(buildProjectClips([])).toEqual([])
  })

  it('裁掉的素材2～3秒不占成片位置，且不改写输入', () => {
    const input = Object.freeze([
      Object.freeze(sourceClip('a', 0, 2)),
      Object.freeze(sourceClip('b', 3, 5)),
    ])
    const result = buildProjectClips(input)
    expect(result).toEqual([
      { ...input[0], projectStart: 0, projectEnd: 2 },
      { ...input[1], projectStart: 2, projectEnd: 4 },
    ])
    expect(input[1]).not.toHaveProperty('projectStart')
    expect(result[0]).not.toBe(input[0])
  })

  it('唯一片段从成片0秒开始，而不是从素材起点开始', () => {
    expect(buildProjectClips([sourceClip('a', 1, 4)])).toEqual([
      { ...sourceClip('a', 1, 4), projectStart: 0, projectEnd: 3 },
    ])
  })

  it('按列表顺序排布，允许重复引用同一素材区间', () => {
    const clips = buildProjectClips([
      sourceClip('later', 3, 5),
      sourceClip('earlier', 0, 1),
      sourceClip('repeat', 3, 5),
    ])
    expect(clips.map(clip => [clip.id, clip.projectStart, clip.projectEnd]))
      .toEqual([['later', 0, 2], ['earlier', 2, 3], ['repeat', 3, 5]])
  })

  it('小数片段累计时长，不提前取整', () => {
    const clips = buildProjectClips([sourceClip('a', 0, 0.1), sourceClip('b', 1, 1.2)])
    expect(clips[1]!.projectStart).toBeCloseTo(0.1)
    expect(clips[1]!.projectEnd).toBeCloseTo(0.3)
  })

  it.each([
    [-1, 2], [2, 2], [3, 2], [NaN, 2], [0, NaN],
    [Infinity, 2], [0, Infinity], [0, -Infinity],
  ])('拒绝非法源区间：%s～%s', (start, end) => {
    expect(() => buildProjectClips([sourceClip('bad', start, end)]))
      .toThrow(RangeError)
  })
})

describe('locateProjectTime：成片位置定位素材', () => {
  it.each([
    [0, 'a', 0], [1, 'a', 1],
    // 内部切点归后一个片段；最后终点仍能定位。
    [2, 'b', 3], [3, 'b', 4], [4, 'b', 5],
  ])('成片第%s秒定位到片段%s的素材第%s秒', (time, clipId, sourceTime) => {
    expect(locateProjectTime(gapClips(), time)).toEqual({
      clipId, assetId: 'asset-1', projectTime: time, sourceTime,
    })
  })

  it.each([[-10, 0, 0], [10, 4, 5]])('越界时间%s限制到合法端点', (time, projectTime, sourceTime) => {
    expect(locateProjectTime(gapClips(), time)).toMatchObject({ projectTime, sourceTime })
  })

  it.each([NaN, Infinity, -Infinity])('非法成片时间%s不制造定位结果', time => {
    expect(locateProjectTime(gapClips(), time)).toBeNull()
  })

  it('空项目无法定位', () => {
    expect(locateProjectTime([], 0)).toBeNull()
  })
})

describe('getProjectTime：明确片段后反向换算', () => {
  it('素材第4秒在第二个片段中对应成片第3秒', () => {
    expect(getProjectTime(gapClips(), 'b', 4)).toBe(3)
  })

  it('重复素材通过片段ID区分在作品中的不同位置', () => {
    const clips = buildProjectClips([sourceClip('a', 1, 3), sourceClip('b', 1, 3)])
    expect(getProjectTime(clips, 'a', 2)).toBe(1)
    expect(getProjectTime(clips, 'b', 2)).toBe(3)
  })

  it('范围外时间按当前函数约定夹到片段端点，页面另行决定是否展示', () => {
    expect(getProjectTime(gapClips(), 'b', 0)).toBe(2)
    expect(getProjectTime(gapClips(), 'b', 10)).toBe(4)
  })

  it('未知片段和空项目无法反向定位', () => {
    expect(getProjectTime(gapClips(), 'missing', 1)).toBeNull()
    expect(getProjectTime([], 'a', 1)).toBeNull()
  })

  it.each([NaN, Infinity, -Infinity])('非法素材时间%s不制造结果', time => {
    expect(getProjectTime(gapClips(), 'a', time)).toBeNull()
  })

  it('有效成片时间往返转换一致，包括内部切点与最后终点', () => {
    for (const time of [0, 0.1, 1.5, 2, 2.7, 4]) {
      const target = locateProjectTime(gapClips(), time)!
      expect(getProjectTime(gapClips(), target.clipId, target.sourceTime)).toBeCloseTo(time)
    }
  })
})
