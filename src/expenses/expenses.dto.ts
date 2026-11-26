import { IsObject, IsOptional, IsString, MaxLength } from 'class-validator';

/**
 * Shape-only validation. Field-level rules (required, money format, split sums) live in
 * expense-form.ts so the form can be re-rendered with friendly errors next to each field.
 * Per-person inputs arrive as objects keyed by user id, e.g. `exact[<uuid>]=250`.
 */
export class ExpenseFormDto {
  @IsString()
  @MaxLength(500)
  description!: string;

  @IsString()
  @MaxLength(40)
  amount!: string;

  @IsString()
  @MaxLength(20)
  date!: string;

  @IsString()
  @MaxLength(60)
  category!: string;

  @IsString()
  @MaxLength(64)
  payer!: string;

  @IsString()
  @MaxLength(10)
  method!: string;

  @IsOptional()
  @IsObject()
  paid?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  include?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  exact?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  percent?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  shares?: Record<string, unknown>;

  @IsOptional()
  @IsString()
  @MaxLength(5000)
  notes?: string;
}

export class ExpenseFiltersDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  category?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  from?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  to?: string;

  @IsOptional()
  @IsString()
  @MaxLength(5)
  deleted?: string;
}

export class CommentDto {
  @IsString()
  @MaxLength(5000)
  body!: string;
}

export class PaymentDto {
  @IsString()
  @MaxLength(64)
  from!: string;

  @IsString()
  @MaxLength(64)
  to!: string;

  @IsString()
  @MaxLength(40)
  amount!: string;

  @IsString()
  @MaxLength(20)
  date!: string;

  @IsOptional()
  @IsString()
  @MaxLength(5000)
  notes?: string;
}
