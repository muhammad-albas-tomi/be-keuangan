import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';
import {
  ADVICE_FEEDBACKS,
  AdviceFeedback,
} from '../enums/advice-feedback.enum';

/** Body `POST /advice/:id/feedback` (kontrak S4 §4 #37); memanggil lagi menimpa nilai lama. */
export class AdviceFeedbackDto {
  @ApiProperty({ enum: AdviceFeedback, example: AdviceFeedback.HELPFUL })
  @IsIn(ADVICE_FEEDBACKS)
  feedback: AdviceFeedback;
}
