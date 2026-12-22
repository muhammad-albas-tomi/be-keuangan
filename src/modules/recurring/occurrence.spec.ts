import { zonedIsoFormatter } from '../transactions/zoned-iso';
import { occurrenceId, startOfLocalDay, uuidV5 } from './occurrence';

describe('occurrence', () => {
  describe('uuidV5', () => {
    it('cocok dengan vektor RFC (namespace DNS)', () => {
      // Python: uuid.uuid5(uuid.NAMESPACE_DNS, 'python.org').
      expect(uuidV5('6ba7b810-9dad-11d1-80b4-00c04fd430c8', 'python.org')).toBe(
        '886313e1-3b8a-5372-9b90-0c9aee199e5d',
      );
    });

    it('occurrenceId deterministik per (ruleId, dueOn) dan berbeda antar tanggal/aturan', () => {
      const rule = '0f8fad5b-d9cb-469f-a165-70867728950e';
      const other = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
      const id = occurrenceId(rule, '2027-01-31');
      expect(id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
      expect(occurrenceId(rule, '2027-01-31')).toBe(id);
      expect(occurrenceId(rule, '2027-02-28')).not.toBe(id);
      expect(occurrenceId(other, '2027-01-31')).not.toBe(id);
    });
  });

  describe('startOfLocalDay', () => {
    const iso = (date: string, timeZone: string) =>
      zonedIsoFormatter(timeZone)(startOfLocalDay(date, timeZone));

    it.each([
      ['2027-01-31', 'Asia/Jakarta', '2027-01-31T00:00:00.000+07:00'],
      ['2027-01-31', 'America/New_York', '2027-01-31T00:00:00.000-05:00'],
      ['2027-07-01', 'America/New_York', '2027-07-01T00:00:00.000-04:00'],
      // Hari pergantian DST New York (lompatan pukul 02:00, bukan tengah malam).
      ['2027-03-14', 'America/New_York', '2027-03-14T00:00:00.000-05:00'],
      ['2027-11-07', 'America/New_York', '2027-11-07T00:00:00.000-04:00'],
      ['2027-01-01', 'Pacific/Kiritimati', '2027-01-01T00:00:00.000+14:00'],
      ['2027-01-01', 'Pacific/Pago_Pago', '2027-01-01T00:00:00.000-11:00'],
      ['2027-01-01', 'Asia/Kathmandu', '2027-01-01T00:00:00.000+05:45'],
      ['2027-01-01', 'UTC', '2027-01-01T00:00:00.000+00:00'],
    ])('%s di %s → %s', (date, timeZone, expected) => {
      expect(iso(date, timeZone)).toBe(expected);
    });

    it('00:00 dilompati DST (Santiago 2026-09-06) → instan valid pertama hari itu (01:00)', () => {
      expect(iso('2026-09-06', 'America/Santiago')).toBe(
        '2026-09-06T01:00:00.000-03:00',
      );
    });

    it('jam mundur melewati tengah malam (Santiago 2027-04-04): 00:00 pertama hari itu', () => {
      expect(iso('2027-04-04', 'America/Santiago')).toBe(
        '2027-04-04T00:00:00.000-04:00',
      );
    });
  });
});
