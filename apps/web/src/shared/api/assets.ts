import { authenticatedFetch } from './auth'

export type AssetSummary={
    id:string
    name:string
    type:'video' | 'image' | 'audio'
    mimeType:string
    ratio: string | null
    duration: number|null
    createdAt:string
}
// 列表请求
export async function getAssetList(signal?: AbortSignal):Promise<AssetSummary[]>{
    // 使用根路径，避免在 /labs/media-frame 等嵌套路由下拼错请求地址。
    const response=await authenticatedFetch('/api/assets', { signal })
    if(response.status===401){
        throw new Error('登录已过期，请重新登录')
    }
    if(!response.ok){
        const errorText=await response.text()
        throw new Error(errorText || `读取资产失败：${response.status}`)
    }
    return(await response.json() as AssetSummary[])
}
// 生成视频地址函数
export function getAssetFileUrl(assetId:string){
    return `/api/assets/${encodeURIComponent(assetId)}/file`
}

export async function uploadEditorVideo(file: File) {
  if (!file.size || file.size > 100 * 1024 * 1024) throw new Error('视频大小须在0～100MB之间')
  const body = new FormData()
  body.append('file', file)
  // multipart边界交给浏览器设置，不手动设置Content-Type。
  const response = await authenticatedFetch('/api/assets/upload-video', { method: 'POST', body })
  const data: unknown = await response.json()
  if (!response.ok) {
    const message = data && typeof data === 'object' && 'message' in data ? data.message : null
    throw new Error(typeof message === 'string' ? message : '视频上传失败')
  }
  if (!data || typeof data !== 'object' || !('id' in data) || typeof data.id !== 'string') throw new Error('上传结果无效')
  return { id: data.id }
}

export async function uploadEditorAudio(file: File) {
  if (!file.size || file.size > 20 * 1024 * 1024) throw new Error('音频大小须在0～20MB之间')
  const body = new FormData()
  body.append('file', file)
  const response = await authenticatedFetch('/api/assets/upload-audio', { method: 'POST', body })
  const data: unknown = await response.json()
  if (!response.ok) {
    const message = data && typeof data === 'object' && 'message' in data ? data.message : null
    throw new Error(typeof message === 'string' ? message : '音频上传失败')
  }
  if (!data || typeof data !== 'object' || !('id' in data) || typeof data.id !== 'string') throw new Error('上传结果无效')
  return { id: data.id }
}

export async function deleteVideoAsset(id: string) {
  const response = await authenticatedFetch(`/api/assets/${encodeURIComponent(id)}`, { method: 'DELETE' })
  const result = await response.json()
  if (!response.ok) throw new Error(result.message || '删除视频失败')
  return result.warning as string | undefined
}

export async function uploadCreationImage(file: File, signal?: AbortSignal) {
  const body = new FormData()
  body.append('file', file)
  const response = await authenticatedFetch('/api/assets/upload-image', { method: 'POST', body, signal })
  const data: unknown = await response.json()
  if (!response.ok) {
    const message = data && typeof data === 'object' && 'message' in data ? data.message : null
    throw new Error(typeof message === 'string' ? message : '首帧图片上传失败')
  }
  if (!data || typeof data !== 'object' || !('id' in data) || typeof data.id !== 'string') throw new Error('上传结果无效')
  return { id: data.id }
}
