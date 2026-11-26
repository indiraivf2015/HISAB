import { IsString, MaxLength } from 'class-validator';

export class CreateUserDto {
  @IsString()
  @MaxLength(200)
  name!: string;

  @IsString()
  @MaxLength(320)
  email!: string;

  @IsString()
  @MaxLength(20)
  role!: string;

  @IsString()
  @MaxLength(500)
  password!: string;
}

export class ResetPasswordDto {
  @IsString()
  @MaxLength(500)
  password!: string;
}
