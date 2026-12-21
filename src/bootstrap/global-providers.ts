import { Provider } from '@nestjs/common';
import { APP_FILTER, APP_PIPE } from '@nestjs/core';
import { BaseValidationPipe } from '../common/bases/base.validation';
import { AllExceptionFilter } from '../common/bases/exceptions/base.exception';

/** Filter dan pipe global; dipakai `AppModule` dan harness e2e. */
export const globalProviders: Provider[] = [
  { provide: APP_FILTER, useClass: AllExceptionFilter },
  { provide: APP_PIPE, useClass: BaseValidationPipe },
];
