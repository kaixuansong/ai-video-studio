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
    const response=await fetch('/api/assets', { signal })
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
