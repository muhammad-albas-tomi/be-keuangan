import { applyDecorators } from '@nestjs/common';
import { IsInt, Max, Min } from 'class-validator';

/**
 * Integer `min..max`. Urutan di `applyDecorators` = urutan pemeriksaan: `BaseValidationPipe` dan
 * `parseFixedItems` hanya melaporkan constraint pertama, jadi `isInt` harus mendahului `min`/`max`
 * (selain itu "100" sebagai string dilaporkan sebagai `max`).
 */
export const IsIntInRange = (min: number, max: number): PropertyDecorator =>
  applyDecorators(IsInt(), Min(min), Max(max));
