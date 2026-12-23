import { ApiProperty } from '@nestjs/swagger';
import { Expose } from 'class-transformer';
import { AdviceFeedback } from '../enums/advice-feedback.enum';
import { AdviceRuleCode } from '../enums/advice-rule-code.enum';

/**
 * `AdviceDto` kontrak S4 §4. Pakai dengan
 * `plainToInstance(ResponseAdviceDto, advice, { excludeExtraneousValues: true })`.
 */
export class ResponseAdviceDto {
  @ApiProperty({ format: 'uuid' })
  @Expose()
  id: string;

  @ApiProperty({ enum: AdviceRuleCode, example: AdviceRuleCode.R02 })
  @Expose()
  ruleCode: AdviceRuleCode;

  @ApiProperty({
    description: 'Bahasa Indonesia, sudah memuat angka rupiah konkret.',
    example: 'Sisa Rp 50.000 hari ini bisa ditabung atau dibawa ke besok.',
  })
  @Expose()
  message: string;

  @ApiProperty({
    type: Number,
    nullable: true,
    minimum: 0,
    description: 'Angka rupiah utama pada pesan; `null` bila tidak ada.',
    example: 50000,
  })
  @Expose()
  amount: number | null;

  @ApiProperty({
    description: 'Tanggal lokal pengguna.',
    example: '2027-01-15',
  })
  @Expose()
  shownOn: string;

  @ApiProperty({ enum: AdviceFeedback, nullable: true })
  @Expose()
  feedback: AdviceFeedback | null;
}
