import { EntityManager } from 'typeorm';
import { lockUserWrites } from './user-lock';

describe('lockUserWrites', () => {
  it('mengirim userId sebagai parameter terikat, bukan interpolasi SQL', async () => {
    const query = jest.fn().mockResolvedValue([{}]);
    const manager = { query } as unknown as EntityManager;
    const hostile = `x'); DROP TABLE users; --`;

    await lockUserWrites(manager, hostile);

    expect(query).toHaveBeenCalledTimes(1);
    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).not.toContain(hostile);
    expect(sql).toMatch(/pg_advisory_xact_lock/);
    expect(params).toEqual([hostile]);
  });

  it('meneruskan kegagalan query ke pemanggil (transaksi pemanggil harus rollback)', async () => {
    const failure = new Error('koneksi putus');
    const manager = {
      query: jest.fn().mockRejectedValue(failure),
    } as unknown as EntityManager;

    await expect(lockUserWrites(manager, 'u1')).rejects.toBe(failure);
  });
});
