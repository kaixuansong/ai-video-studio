import { Controller,Get ,Body,Post,Param,Delete,HttpCode,HttpStatus } from "@nestjs/common";
import { ConversationsService } from "./conversations.service.js";
import type { CreateConversationInput } from './conversations.service.js'

@Controller('conversations')
export class ConversationsController{
    constructor(private readonly conversationsService:ConversationsService){}

    @Get()
    findAll(){
        return this.conversationsService.findAll()
    }
    @Post()
    create(@Body() body: CreateConversationInput) {
        return this.conversationsService.create(body)
    }
    @Post(':id/turns')
    addTurn(@Param('id')id:string,@Body()body:CreateConversationInput){
        return this.conversationsService.addTurn(id,body)
    }
    @Get(':id')
    findOne(@Param('id') id: string){
        return this.conversationsService.findOne(id)
    }
    @Delete(':conversationId/turns/:turnId')
    @HttpCode(HttpStatus.NO_CONTENT)
    // 这是 状态码装饰器，强制接口返回 204 No Content。对于 DELETE 操作，通常客户端只需要知道“删除成功了”即可。
//      既然数据已经被删了，再返回被删的数据既浪费流量，也没有意义。
//      这是 RESTful API 的最佳实践。
    async deleteTurn(@Param('conversationId') conversationId: string,@Param('turnId') turnId: string,
    ) {
        await this.conversationsService.deleteTurn(
            conversationId,
            turnId,
        )
    }
    @Post(':conversationId/turns/:turnId/reply')
    @HttpCode(HttpStatus.OK)
    replyToTurn(
    @Param('conversationId') conversationId: string,
    @Param('turnId') turnId: string,
    ) {
    return this.conversationsService.replyToTurn(
        conversationId,
        turnId,
    );
    }
}