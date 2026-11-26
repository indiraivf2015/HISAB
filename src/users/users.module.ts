import { Module } from '@nestjs/common';
import { GroupsModule } from '../groups/groups.module';
import { AdminController } from './admin.controller';
import { UsersService } from './users.service';

@Module({
  imports: [GroupsModule],
  controllers: [AdminController],
  providers: [UsersService],
  exports: [UsersService],
})
export class UsersModule {}
