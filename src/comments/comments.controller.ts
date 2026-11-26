import {
  Body,
  Controller,
  NotFoundException,
  Param,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { ExpenseMemberGuard } from '../auth/guards';
import { Me } from '../common/decorators';
import { flash } from '../common/flash';
import type { CurrentUser } from '../common/request';
import { CommentDto } from '../expenses/expenses.dto';
import { ExpensesService } from '../expenses/expenses.service';
import { CommentsService, MAX_COMMENT } from './comments.service';

@Controller('expenses/:id/comments')
@UseGuards(ExpenseMemberGuard)
export class CommentsController {
  constructor(
    private readonly comments: CommentsService,
    private readonly expenses: ExpensesService,
  ) {}

  @Post()
  async add(
    @Me() me: CurrentUser,
    @Param('id') id: string,
    @Body() body: CommentDto,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const expense = await this.expenses.get(id);
    if (!expense) throw new NotFoundException();
    const text = body.body.trim();
    if (!text) flash(req, 'error', 'Write something first.');
    else if (text.length > MAX_COMMENT)
      flash(req, 'error', `Comments can be up to ${MAX_COMMENT} characters.`);
    else await this.comments.add(expense, me.id, text);
    res.redirect(303, `/expenses/${id}#comments`);
  }
}
