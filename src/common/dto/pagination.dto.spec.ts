import { ArgumentMetadata, BadRequestException } from '@nestjs/common';
import { BaseValidationPipe } from '../bases/base.validation';
import { QueryParameterDto } from './query-parameter.dto';

const metadata: ArgumentMetadata = {
  type: 'query',
  metatype: QueryParameterDto,
};
const pipe = new BaseValidationPipe();

async function errorsFor(query: Record<string, string>) {
  try {
    await pipe.transform(query, metadata);
    return [];
  } catch (error) {
    expect(error).toBeInstanceOf(BadRequestException);
    return (error as BadRequestException).getResponse() as {
      message: { code: string; attr: string }[];
    };
  }
}

describe('PaginationDto (lewat BaseValidationPipe, query string)', () => {
  it('default page=1, limit=10 dan mengonversi string ke number', async () => {
    await expect(pipe.transform({}, metadata)).resolves.toMatchObject({
      page: 1,
      limit: 10,
    });
    await expect(
      pipe.transform({ page: '2', limit: '100' }, metadata),
    ).resolves.toMatchObject({ page: 2, limit: 100 });
  });

  it.each([
    [{ limit: '101' }, 'max', 'limit'],
    [{ limit: '0' }, 'min', 'limit'],
    [{ limit: '1.5' }, 'isInt', 'limit'],
    [{ page: '0' }, 'min', 'page'],
    [{ page: 'abc' }, 'isInt', 'page'],
  ])('%p → 400 %s pada %s', async (query, code, attr) => {
    const response = await errorsFor(query);
    expect(response).toMatchObject({ message: [{ code, attr }] });
  });

  it('query tak dikenal → whitelistValidation', async () => {
    const response = await errorsFor({ userId: 'x' });
    expect(response).toMatchObject({
      message: [{ code: 'whitelistValidation', attr: 'userId' }],
    });
  });
});
