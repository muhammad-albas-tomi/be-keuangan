import { resolveIdentifier } from './identifier';

describe('resolveIdentifier (D-25)', () => {
  it.each([
    [' Budi@Example.COM ', { email: 'budi@example.com' }],
    ['a@b', { email: 'a@b' }],
    [' Budi_Santoso ', { username: 'budi_santoso' }],
    ['budi.santoso', { username: 'budi.santoso' }],
  ])('%p → %p', (identifier, expected) => {
    expect(resolveIdentifier(identifier)).toEqual(expected);
  });
});
