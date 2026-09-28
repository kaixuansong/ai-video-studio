import { Controller,Get ,Body,Post,Param} from "@nestjs/common";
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

}