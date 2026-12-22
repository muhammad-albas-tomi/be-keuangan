import { ApiProperty } from '@nestjs/swagger';

export class BasePaginationResponse {
  @ApiProperty()
  page: number;

  @ApiProperty()
  totalPage: number;

  @ApiProperty()
  totalData: number;

  constructor(page?: number, totalPage?: number, totalData?: number) {
    this.page = page ? page : 1;
    this.totalPage = totalPage ? totalPage : 1;
    this.totalData = totalData ? totalData : 0;
  }
}

export class BaseSuccessResponse<TData> {
  @ApiProperty()
  data: TData | TData[];

  @ApiProperty()
  meta?: BasePaginationResponse | null;

  constructor(data: TData | TData[], meta?: BasePaginationResponse) {
    this.data = data;
    this.meta = meta || null;
  }
}

/** Data terstruktur pendamping satu error (mis. `{ maxRealistic }`); klien tidak mem-parse `detail`. */
export type ErrorMeta = Record<string, number | string>;

export class BaseExceptionResponse {
  code: string;
  detail: string;
  attr: string | null;
  /**
   * Opsional dan aditif: key hanya ada bila error membawanya (bukan `null`). `declare` supaya
   * class field ES2022 tidak membuat key `meta: undefined` di setiap instans.
   */
  declare meta?: ErrorMeta;

  constructor(code: string, detail: string, attr?: string, meta?: ErrorMeta) {
    this.code = code;
    this.detail = detail;
    this.attr = attr ? attr : null;
    if (meta) this.meta = meta;
  }
}

export class BaseErrorResponse {
  @ApiProperty()
  type: string;

  @ApiProperty()
  errors: BaseExceptionResponse | BaseExceptionResponse[] | string | object;

  @ApiProperty()
  path: string;

  @ApiProperty()
  timestamp?: Date;

  constructor(
    type: string,
    errors: BaseExceptionResponse | BaseExceptionResponse[] | string | object,
    path?: string,
    timestamp?: Date,
  ) {
    this.type = type;
    this.errors = errors;
    this.path = path ? path : 'pathUrl';
    this.timestamp = timestamp ? timestamp : new Date();
  }
}

export class ResponseWrapperService {
  list<TData>(
    data: TData,
    meta: BasePaginationResponse,
  ): BaseSuccessResponse<TData> {
    return new BaseSuccessResponse(data, meta);
  }

  detail<TData>(data: TData): BaseSuccessResponse<TData> {
    const result = new BaseSuccessResponse(data);
    delete result.meta;
    return result;
  }

  error(
    type: string,
    errors: BaseExceptionResponse | BaseExceptionResponse[] | string | object,
    path: string,
    timestamp?: Date,
  ): BaseErrorResponse {
    return new BaseErrorResponse(type, errors, path, timestamp);
  }
}
