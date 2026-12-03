import { BadRequestException,Injectable,InternalServerErrorException ,BadGatewayException,NotFoundException} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { PrismaService } from '../prisma/prisma.service.js'
import { AssetsService } from '../assets/assets.service.js'
import type { GenerationTask } from '../generated/prisma/client.js'

type VideoRatio = '16:9' | '9:16' | '1:1'
export type CreateVideoTaskInput={
    turnId?: string
    prompt:string
    ratio:VideoRatio
}
type ArkCreateTaskResponse={
    id:string
}
type VideoTaskStatus =
  | 'queued'
  | 'running'
  | 'cancelled'
  | 'succeeded'
  | 'failed'


type ArkGetTaskResponse = {
  id: string
  status: VideoTaskStatus
  content?: {
    video_url?: string
  }
  error?: {
    message?: string
  }
}



@Injectable()
export class VideoTasksService{
    // 自主创作查询与全局通知可能同时读同一任务，共用在途读取/转存。
    private readonly reads = new Map<string, Promise<Awaited<ReturnType<VideoTasksService['readTask']>>>>()
    //在创建这个服务时，请自动把配置服务（ConfigService）交给我
    constructor(private readonly configService:ConfigService,
    private readonly prisma: PrismaService,
    private readonly assetsService: AssetsService,){}
    
    async create(input:CreateVideoTaskInput, options?: { agentExecution: boolean }){
        let firstFrameAssetId: string | null = null
        if(!input.prompt?.trim()){
            throw new BadRequestException('视频描述不能为空')
        }
        const supportedRatios=['16:9','9:16','1:1']
        if(!supportedRatios.includes(input.ratio)){
            throw new BadRequestException('不支持该视频比例')
        }
        // 作用是验证 turnId 是否存在于数据库中。
        if (input.turnId) {
            const turn = await this.prisma.creationTurn.findUnique({
                where: {
                    id: input.turnId,
                },
                select: {
                    id: true,
                    mode: true,
                    ratio: true,
                    generationPrompt: true,
                    firstFrameAssetId: true,
                    referenceImage: { select: { status: true, assetId: true } },
                },
        })

        if (!turn) {
                throw new BadRequestException('创作轮次不存在')
            }
            // 图片只能来自已保存的本轮输入，不能由工具或调用者临时替换。
            firstFrameAssetId = turn.firstFrameAssetId
            if (turn.referenceImage) {
                if (turn.referenceImage.status !== 'succeeded' || !turn.referenceImage.assetId) {
                    throw new BadRequestException('参考图尚未就绪，不能生成视频')
                }
                // 本轮AI首帧是不可变产物，不能误用输入框后来选的图片。
                firstFrameAssetId = turn.referenceImage.assetId
            }

            // 隐藏前端按钮不等于后端校验。Agent只接受已保存的有效描述，
            // 防止手工请求把追问、旧描述或修改后的比例直接提交为视频任务。
            // 直接视频模式仍允许用户自行填写提示词。
            if (turn.mode === 'agent' && (
                !options?.agentExecution ||
                !turn.generationPrompt ||
                input.prompt.trim() !== turn.generationPrompt ||
                input.ratio !== turn.ratio
            )) {
                throw new BadRequestException('请从Agent执行入口提交有效方案，不能绕过授权和去重')
            }
        }
        const provider=this.configService.get<string>('VIDEO_PROVIDER')||'mock'

        if(provider==='mock'){
            return this.createMockTask(input)
        }
        if(provider==='ark'){
            const imageDataUrl = firstFrameAssetId
                ? await this.assetsService.readImageDataUrl(firstFrameAssetId) : null
            return this.createArkTask(input, imageDataUrl)
        }
        throw new InternalServerErrorException(
        'VIDEO_PROVIDER 只能是 mock 或 ark',
        )

    }
    get(taskId: string) {
        const pending = this.reads.get(taskId)
        if (pending) return pending
        const request = this.readTask(taskId).finally(() => { this.reads.delete(taskId) })
        this.reads.set(taskId, request)
        return request
    }
    // 切页时Agent可能还未提交视频；只读原运行，不启动或恢复创作。
    async getRunTask(turnId: string) {
        const turn = await this.prisma.creationTurn.findUnique({ where: { id: turnId }, select: {
            run: { select: { status: true, updatedAt: true } },
            generationTasks: { where: { kind: 'video' }, orderBy: { createdAt: 'desc' }, take: 1, select: { id: true } },
        } })
        if (!turn) throw new NotFoundException('创作轮次不存在')
        const task = turn.generationTasks[0]
        return { task: task ? await this.get(task.id) : null,
            run: turn.run ? { status: turn.run.status, updatedAt: turn.run.updatedAt.toISOString() } : null,
            active: !!turn.run && ['queued', 'running', 'waiting_video'].includes(turn.run.status) }
    }
    private async readTask(taskId: string) {
        if (!taskId) {
            throw new BadRequestException('ID不能为空')
        }

        const task = await this.prisma.generationTask.findUnique({
            where: {
            id: taskId,
            },
            // asset是关联记录，不是GenerationTask表里的assetId列。
            // 一起查出来，已保存的视频就不必再依赖方舟任务是否存在。
            include: {
                asset: {
                    select: { id: true },
                },
            },
        })

        if (!task) {
            throw new NotFoundException('视频任务不存在')
        }
        //把修改后的记录返回,这个返回对象被赋值给completedTask
        if (task.provider === 'mock') {
            const completedTask =
            task.status === 'queued'
                ? await this.prisma.generationTask.update({
                    where: {
                    id: task.id,
                    },
                    data: {
                    status: 'succeeded',
                    videoUrl: '/mock/demo-video.mp4',
                    },
                })
                : task

            return {
            taskId: completedTask.id,
            status: completedTask.status,
            source: completedTask.provider,
            ratio: completedTask.ratio,
            duration: completedTask.duration,
            resolution: completedTask.resolution,
            seed: completedTask.seed,
            videoUrl: completedTask.videoUrl,
            assetId: task.asset?.id ?? null,
            errorMessage: completedTask.errorMessage,
            }
        }

        // 终态已经保存在本地，不再为“读取旧结果”查询方舟。
        // 这个判断放在providerTaskId检查前：已有资产不依赖外部任务ID。
        if (
            task.status === 'succeeded' ||
            task.status === 'failed' ||
            task.status === 'cancelled'
        ) {
            return this.saveVideoAndGetResult(task, task.asset?.id ?? null)
        }

        if (!task.providerTaskId) {
            throw new InternalServerErrorException('方舟任务缺少 Provider 任务 ID')
        }

        // queued/running还需要从方舟同步真实进度。
        return this.getArkTask(task.id, task.providerTaskId)
    }
    private async createMockTask(input: CreateVideoTaskInput) {
        const task = await this.prisma.generationTask.create({
            data: {
            prompt: input.prompt.trim(),
            provider: 'mock',
            kind: 'video',
            ratio: input.ratio,
            turnId: input.turnId || null,
            },
        })

        return {
            taskId: task.id,
            status: task.status,
        }
    }
    private async createArkTask(input:CreateVideoTaskInput, imageDataUrl: string | null){
        const apiKey = this.configService.get<string>('ARK_API_KEY')
        const baseUrl = this.configService.get<string>('ARK_BASE_URL')
        const model = this.configService.get<string>('ARK_VIDEO_MODEL')
        if (!apiKey || !baseUrl || !model) {
            throw new InternalServerErrorException(
                '方舟环境变量配置不完整',
            )
        }
        let response:Response
        try{
            response=await fetch(
                `${baseUrl}/contents/generations/tasks`,
                {
                    method:'POST',
                    headers:{
                        Authorization:`Bearer ${apiKey}`,
                        'Content-Type':'application/json',
                    },
                    body:JSON.stringify({
                        model,
                        content:[
                            {
                                type:'text',
                                text:input.prompt.trim()
                            },
                            ...(imageDataUrl ? [{
                                type: 'image_url',
                                image_url: { url: imageDataUrl },
                                role: 'first_frame',
                            }] : []),
                        ],
                        resolution:'720p',
                        ratio: input.ratio,
                        duration: 5,
                        seed: -1,
                        camera_fixed: false,
                        watermark: false,
                    }),
                    // 超时可能已在Provider创建成功；Agent保留一次性占用，不自动重发。
                    signal: AbortSignal.timeout(30_000),
                }
            )
        }catch{
            throw new BadGatewayException('无法连接火山方舟')
        }
        if(!response.ok){
            const errorText=await response.text()
            throw new BadGatewayException(
                `方舟创建视频任务失败：${response.status} ${errorText}`,
            )
        }
        const result = (await response.json()) as ArkCreateTaskResponse
        if (!result.id) {
            throw new BadGatewayException(
                '方舟没有返回视频任务 ID',
            )
        }
         const task = await this.prisma.generationTask.create({
            data: {
                providerTaskId: result.id,
                prompt: input.prompt.trim(),
                provider: 'ark',
                kind: 'video',
                ratio: input.ratio,
                duration: 5,
                resolution: '720p',
                seed: -1,
                turnId: input.turnId || null,
            },
        })

            return {
                taskId: task.id,
                status: task.status
            }
        
    }
    private async getArkTask(taskId:string,providerTaskId: string,){
        const apiKey=this.configService.get<string>('ARK_API_KEY')
        const baseUrl =this.configService.get<string>('ARK_BASE_URL')
        if (!apiKey || !baseUrl) {
            throw new InternalServerErrorException(
                '方舟环境变量配置不完整',
            )
        }
        let response: Response
        try{
            response=await fetch(`${baseUrl}/contents/generations/tasks/${encodeURIComponent(providerTaskId)}`,
                {
                    headers:{
                        Authorization: `Bearer ${apiKey}`,
                    },
                    signal: AbortSignal.timeout(30_000),
                }
            )
        }
        catch{
            throw new BadGatewayException('无法连接火山方舟')
        }
        if(!response.ok){
            const errorText=await response.text()
            throw new BadGatewayException(
                `查询方舟视频任务失败：${response.status} ${errorText}`,
            )
        }
        const result =(await response.json()) as ArkGetTaskResponse
        const updatedTask = await this.prisma.generationTask.update({
            where: {
            id: taskId,
            },
            data: {
            status: result.status,
            videoUrl: result.content?.video_url ?? null,
            errorMessage: result.error?.message ?? null,
            },
            include: {
                asset: {
                    select: { id: true },
                },
            },
        })

        return this.saveVideoAndGetResult(updatedTask, updatedTask.asset?.id ?? null)
    }

    // 本地终态与刚从方舟同步的结果，共用保存/返回逻辑，避免两处分支漏字段。
    // 已有资产：直接返回；生成成功但上次转存失败：仍可用已存URL尝试保存。
    // 这里不会重新创建视频，也不会因为保存失败把生成状态改为failed。
    private async saveVideoAndGetResult(task: GenerationTask, existingAssetId: string | null) {
        let assetId = existingAssetId
        if (
            !assetId &&
            task.status === 'succeeded' &&
            task.videoUrl
        ) {
            try {
                const asset = await this.assetsService.saveGeneratedVideo({
                    generationTaskId: task.id,
                    sourceUrl: task.videoUrl,
                    name: task.prompt,
                    ratio: task.ratio,
                    duration: task.duration,
                })
                assetId = asset.id
            } catch (error) {
                console.error('永久保存视频失败', error)
            }
        }
        return {
            taskId: task.id,
            status: task.status,
            source: 'real',
            ratio: task.ratio,
            duration: task.duration,
            resolution: task.resolution,
            seed: task.seed,
            videoUrl: task.videoUrl,
            // 本系统永久资产 ID
            assetId,
            errorMessage: task.errorMessage,
        }
    }
    // 取消或删除视频生成任务
    async removeExternalTask(taskId:string){
        const task=await this.prisma.generationTask.findUnique({
            where:{
                id:taskId
            }
        })
          if (!task) {
            throw new NotFoundException('视频任务不存在')
        }
         // 方舟不允许取消或删除 running 任务。
           if (task.status === 'running') {
            throw new BadRequestException(
            '任务正在生成，完成后才能删除对话内容',
            )
        }
          // Mock 没有外部记录，后面直接删除本地数据库记录。
            if (task.provider === 'mock') {
                return
            }
          // cancelled 不支持再次调用方舟 DELETE，
            // 清空对话时只删除本地记录。
            if (task.status === 'cancelled') {
                return
            }
        const apiKey=this.configService.get<string>('ARK_API_KEY')
        const baseUrl=this.configService.get<string>('ARK_BASE_URL')
        if (!apiKey || !baseUrl) {
            throw new InternalServerErrorException(
            '方舟环境变量配置不完整',
            )
        }
        const providerTaskId = task.providerTaskId

        if (!providerTaskId) {
            throw new InternalServerErrorException(
                '方舟任务缺少 Provider 任务 ID',
            )
        }
        let response:Response
        try{
            response=await fetch(
                 `${baseUrl}/contents/generations/tasks/${encodeURIComponent(providerTaskId)}`,
                 {
                    method:'DELETE',
                    headers:{
                        Authorization:`Bearer ${apiKey}`
                    }
                 }
            )
        }catch{
            throw new BadGatewayException('无法连接火山方舟')
        }
          if (!response.ok) {
            const errorText = await response.text()

            throw new BadGatewayException(
            `删除方舟任务失败：${response.status} ${errorText}`,
            )
        }
    }
    async cancel(taskId: string) {
        const task =
            await this.prisma.generationTask.findUnique({
            where: {
                id: taskId,
            },
            })

        if (!task) {
            throw new NotFoundException('视频任务不存在')
        }

        if (task.status !== 'queued') {
            throw new BadRequestException(
            '只有排队中的任务可以取消',
            )
        }

        // 复用已经写好的方舟 DELETE 请求
        await this.removeExternalTask(task.id)

        const cancelledTask =
            await this.prisma.generationTask.update({
            where: {
                id: task.id,
            },
            data: {
                status: 'cancelled',
            },
            })

        return {
            taskId: cancelledTask.id,
            status: cancelledTask.status,
        }
    }
}
