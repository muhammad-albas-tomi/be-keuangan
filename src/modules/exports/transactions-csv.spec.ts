import { TransactionSource } from '../transactions/enums/transaction-source.enum';
import { TransactionType } from '../transactions/enums/transaction-type.enum';
import {
  csvCell,
  transactionCsvHeader,
  transactionCsvLine,
  TransactionCsvRow,
} from './transactions-csv';

const text = (value: string) => csvCell(value, { text: true });
const plain = (value: string) => csvCell(value, { text: false });

const ROW: TransactionCsvRow = {
  id: '0b9f3c1e-5b7a-4f3e-9a51-2f4d8c0e7a11',
  occurredOn: '2027-03-15',
  occurredAt: '2027-03-15T12:30:00.000+07:00',
  type: TransactionType.EXPENSE,
  source: TransactionSource.MANUAL,
  accountName: 'Dompet',
  toAccountName: null,
  categoryName: 'Makan',
  amount: '25000',
  note: null,
};

describe('csvCell', () => {
  it.each([
    ['=SUM(A1:A2)', "'=SUM(A1:A2)"],
    ['+62812', "'+62812"],
    ['-5000', "'-5000"],
    ['@user', "'@user"],
    ['\tcmd', "'\tcmd"],
  ])(
    'sel teks berawalan injeksi rumus %j diberi awalan kutip tunggal',
    (value, expected) => {
      expect(text(value)).toBe(expected);
    },
  );

  it('CR di awal sel teks diberi awalan lalu dikutip karena memuat baris baru', () => {
    expect(text('\r=1+1')).toBe(`"'\r=1+1"`);
  });

  it('karakter rumus di tengah tidak diubah', () => {
    expect(text('makan=enak+murah-@')).toBe('makan=enak+murah-@');
  });

  it('teks biasa dan sel kosong apa adanya', () => {
    expect(text('Makan siang')).toBe('Makan siang');
    expect(text('')).toBe('');
  });

  it('koma, kutip, dan baris baru dikutip ganda; kutip digandakan', () => {
    expect(text('nasi, telur')).toBe('"nasi, telur"');
    expect(text('kata "murah"')).toBe('"kata ""murah"""');
    expect(text('baris1\nbaris2')).toBe('"baris1\nbaris2"');
    expect(text('baris1\r\nbaris2')).toBe('"baris1\r\nbaris2"');
  });

  it('kombinasi: awalan rumus dan kutip/koma → awalan dulu, lalu seluruh sel dikutip', () => {
    expect(text('=HYPERLINK("http://x","klik")')).toBe(
      `"'=HYPERLINK(""http://x"",""klik"")"`,
    );
    expect(text('-1,5')).toBe(`"'-1,5"`);
    expect(text('@a\n"b"')).toBe(`"'@a\n""b"""`);
  });

  it('sel bukan teks tidak diberi awalan rumus, tetapi tetap di-escape', () => {
    expect(plain('-5')).toBe('-5');
    expect(plain('+07:00')).toBe('+07:00');
    expect(plain('a,b')).toBe('"a,b"');
  });
});

describe('transactionCsvHeader', () => {
  it('BOM UTF-8, judul Indonesia berurutan, CRLF', () => {
    expect(transactionCsvHeader()).toBe(
      '\uFEFFtanggal,waktu,jenis,sumber,akun,akun_tujuan,kategori,nominal,catatan,id\r\n',
    );
  });
});

describe('transactionCsvLine', () => {
  it('pengeluaran manual: kolom berurutan, kosong untuk akun tujuan dan catatan null', () => {
    expect(transactionCsvLine(ROW)).toBe(
      `2027-03-15,2027-03-15T12:30:00.000+07:00,pengeluaran,manual,Dompet,,Makan,25000,,${ROW.id}\r\n`,
    );
  });

  it('transfer: akun tujuan terisi, kategori kosong; nominal besar tanpa pemisah ribuan', () => {
    expect(
      transactionCsvLine({
        ...ROW,
        type: TransactionType.TRANSFER,
        toAccountName: 'Bank',
        categoryName: null,
        amount: '9007199254740991',
      }),
    ).toBe(
      `2027-03-15,2027-03-15T12:30:00.000+07:00,transfer,manual,Dompet,Bank,,9007199254740991,,${ROW.id}\r\n`,
    );
  });

  it.each([
    [
      TransactionType.INCOME,
      TransactionSource.ADJUSTMENT,
      'pemasukan,penyesuaian',
    ],
    [
      TransactionType.EXPENSE,
      TransactionSource.RECURRING,
      'pengeluaran,berulang',
    ],
  ])('label jenis dan sumber %s/%s', (type, source, labels) => {
    expect(transactionCsvLine({ ...ROW, type, source })).toContain(
      `,${labels},`,
    );
  });

  it('semua sel teks (akun, akun tujuan, kategori, catatan) dilindungi dan di-escape', () => {
    expect(
      transactionCsvLine({
        ...ROW,
        type: TransactionType.TRANSFER,
        accountName: '=A1',
        toAccountName: '+B, "C"',
        categoryName: '@kat',
        note: '-catatan\nbaris dua',
      }),
    ).toBe(
      `2027-03-15,2027-03-15T12:30:00.000+07:00,transfer,manual,'=A1,"'+B, ""C""",'@kat,25000,"'-catatan\nbaris dua",${ROW.id}\r\n`,
    );
  });
});
