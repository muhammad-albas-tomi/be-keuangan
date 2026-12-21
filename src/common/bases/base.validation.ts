import {
  ArgumentMetadata,
  BadRequestException,
  Injectable,
  PipeTransform,
  Type,
} from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate, ValidationError } from 'class-validator';
import { BaseExceptionResponse } from './base.response';

@Injectable()
export class BaseValidationPipe implements PipeTransform {
  async transform(
    value: unknown,
    { metatype, type }: ArgumentMetadata,
  ): Promise<unknown> {
    // Parameter dekorator kustom (mis. `@CurrentUser()`) berasal dari server, bukan input klien.
    if (type === 'custom' || !metatype || !this.toValidate(metatype)) {
      return value;
    }

    // Request tanpa body → `value` undefined; `plainToInstance` mengembalikannya apa adanya
    // dan `validate(undefined)` melempar (500). Perlakukan sebagai objek kosong → 400 per field.
    const object = plainToInstance<object, unknown>(
      metatype,
      value ?? {},
    ) as Record<string, unknown>;
    // Properti yang tidak dideklarasikan di DTO → 400 `whitelistValidation` (cegah mass assignment).
    const errors: ValidationError[] = await validate(object, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });

    if (errors.length > 0) {
      throw new BadRequestException(this.formatErrors(errors));
    }

    return object;
  }

  private toValidate(metatype: Type<unknown>): boolean {
    const types: Type<unknown>[] = [String, Boolean, Number, Array, Object];
    return !types.includes(metatype);
  }

  private formatErrors(errors: ValidationError[]): BaseExceptionResponse[] {
    return errors.map((err) => {
      if (!err.constraints)
        return new BaseExceptionResponse(
          'unknown_error',
          'Unknown validation error',
          err.property,
        );

      const [code, detail] = Object.entries(err.constraints)[0];
      return new BaseExceptionResponse(code, detail, err.property);
    });
  }
}
