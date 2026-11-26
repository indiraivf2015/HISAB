import { IsArray, IsOptional, IsString, MaxLength } from 'class-validator';

export class CreateGroupDto {
  @IsString()
  @MaxLength(500)
  name!: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  members?: string[];
}

export class GroupSettingsDto {
  @IsString()
  @MaxLength(500)
  name!: string;

  /** Checkbox: present when ticked. */
  @IsOptional()
  @IsString()
  @MaxLength(5)
  simplify?: string;
}

export class AddMemberDto {
  @IsString()
  @MaxLength(64)
  userId!: string;
}
