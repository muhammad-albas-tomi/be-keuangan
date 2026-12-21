import { BadRequestException } from '@nestjs/common';
import { IsNotEmpty, IsString } from 'class-validator';
import { BaseValidationPipe } from './base.validation';

class SampleDto {
  @IsNotEmpty()
  @IsString()
  password: string;
}

describe('BaseValidationPipe', () => {
  const pipe = new BaseValidationPipe();
  const body = (value: unknown) =>
    pipe.transform(value, { type: 'body', metatype: SampleDto });

  it('request tanpa body (undefined) → 400 per field, bukan error tak terduga', async () => {
    const error: unknown = await body(undefined).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BadRequestException);
    expect(
      JSON.stringify((error as BadRequestException).getResponse()),
    ).toContain('"attr":"password"');
  });

  it('body valid → instance DTO', async () => {
    await expect(body({ password: 'x' })).resolves.toMatchObject({
      password: 'x',
    });
  });
});
