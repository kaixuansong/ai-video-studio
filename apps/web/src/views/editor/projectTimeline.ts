// 解决素材时间（原视频）和成片时间（最终作品）之间的映射
// 时间映射所需要的片段信息。也就是描述从原素材中取哪一段
// 与EditorPage中的VideoClip字段相同，不需要修改原来的VideoClip。
export type SourceClip = {
  id: string
  assetId: string
  sourceStart: number
  sourceEnd: number
  // 原声音量属于这次片段引用；缺省为1，兼容已有工程。
  volume?: number
}

// 在原有素材信息上，增加计算出来的成片位置。额外知道片段在成片中的位置
export type ProjectClip = SourceClip & {
  projectStart: number//表示在成片中的位置。成片中的第几秒
  projectEnd: number
}

// 根据片段顺序，计算每个片段在成片中的位置。每个片段从成片的哪一秒开始，到哪一秒结束？
export function buildProjectClips(
  clips: readonly SourceClip[],
): ProjectClip[] {
  // 下一个片段应该从成片的哪一秒开始。
  let cursor = 0

  return clips.map(clip => {
    const duration = clip.sourceEnd - clip.sourceStart//片段的时长

    if (
      !Number.isFinite(clip.sourceStart) ||
      !Number.isFinite(clip.sourceEnd) ||
      clip.sourceStart < 0 ||
      duration <= 0
    ) {
      throw new RangeError('片段源区间不合法')
    }
    // 
    const result = {
      ...clip,
      projectStart: cursor,
      projectEnd: cursor + duration,
    }

    // 后一个片段紧接当前片段，不保留原素材中被裁掉的空白。
    cursor = result.projectEnd

    return result
  })
}

// 成片时间 → 对应片段及原素材时间。
// 用户点击成片第3秒。播放器不能直接写：video.currentTime = 3
export function locateProjectTime(
  clips: readonly ProjectClip[],
  time: number,
) {
  const last = clips[clips.length - 1]

  if (!last || !Number.isFinite(time)) {
    return null
  }

  const projectTime = Math.max(
    0,
    Math.min(last.projectEnd, time),
  )

  // 内部切点属于后一个片段。
  // 例如A为0～2，B为2～4，点击第2秒应该选中B。
  // 最后的第4秒则属于最后一段的终点。
//   找到这个成片时间属于哪个片段
  const clip =
    clips.find(item => projectTime < item.projectEnd) ?? last
// 将成片时间转换为原素材时间
  return {
    clipId: clip.id,
    assetId: clip.assetId,
    projectTime,
    sourceTime:
      clip.sourceStart + (projectTime - clip.projectStart),
  }
}

// 当前片段 + 原素材时间 → 成片时间。视频播放时，成片播放头应该在哪里？
export function getProjectTime(
  clips: readonly ProjectClip[],
  clipId: string,
  sourceTime: number,
) {
  const clip = clips.find(item => item.id === clipId)

  if (!clip || !Number.isFinite(sourceTime)) {
    return null
  }

  const localTime = Math.max(
    0,
    Math.min(
      clip.sourceEnd - clip.sourceStart,
      sourceTime - clip.sourceStart,
    ),
  )

  return clip.projectStart + localTime
}
