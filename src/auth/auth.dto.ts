import { IsOptional, IsString, MaxLength } from 'class-validator';

export class LoginDto {
  @IsString()
  @MaxLength(320)
  email!: string;

  @IsString()
  @MaxLength(500)
  password!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  next?: string;
}

export class ChangePasswordDto {
  @IsString()
  @MaxLength(500)
  current!: string;

  @IsString()
  @MaxLength(500)
  password!: string;

  @IsString()
  @MaxLength(500)
  confirm!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  next?: string;
}
