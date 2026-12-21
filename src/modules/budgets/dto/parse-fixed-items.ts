import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { BaseExceptionResponse } from 'src/common/bases/base.response';
import { BadRequestException } from 'src/common/bases/exceptions/templates/bad-request.exception';
import { FixedItemInputDto } from './fixed-item-input.dto';

/**
 * Memvalidasi isi `fixedItems` per butir. `BaseValidationPipe` hanya melaporkan constraint
 * tingkat atas (error nested menjadi `unknown_error`), jadi butir divalidasi di sini dan setiap
 * error diberi `attr` berindeks (`fixedItems[2].amount`) agar FE bisa memetakannya per field.
 * Semua butir dilaporkan sekaligus, dengan constraint pertama yang gagal per field (seperti pipe).
 * Σ amount wajib safe integer (kolom `fixedTotal` bigint, D-13).
 */
export function parseFixedItems(raw: readonly unknown[]): FixedItemInputDto[] {
  const errors: BaseExceptionResponse[] = [];
  let total = 0;

  const items = raw.map((value, index) => {
    const attr = `fixedItems[${index}]`;
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      errors.push(
        new BaseExceptionResponse(
          'isObject',
          'Butir tagihan harus berupa objek',
          attr,
        ),
      );
      return null;
    }

    const item = plainToInstance(FixedItemInputDto, value);
    for (const error of validateSync(item, {
      whitelist: true,
      forbidNonWhitelisted: true,
    })) {
      const [code, detail] = Object.entries(error.constraints ?? {})[0] ?? [
        'unknown_error',
        'Unknown validation error',
      ];
      errors.push(
        new BaseExceptionResponse(code, detail, `${attr}.${error.property}`),
      );
    }
    if (typeof item.amount === 'number') total += item.amount;
    return item;
  });

  if (errors.length === 0 && total > Number.MAX_SAFE_INTEGER) {
    errors.push(
      new BaseExceptionResponse(
        'max',
        `Total tagihan tetap tidak boleh melebihi ${Number.MAX_SAFE_INTEGER}`,
        'fixedItems',
      ),
    );
  }
  if (errors.length > 0) throw new BadRequestException(errors);

  return items as FixedItemInputDto[];
}
