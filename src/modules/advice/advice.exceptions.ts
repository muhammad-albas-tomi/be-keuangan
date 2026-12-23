import { NotFoundException } from 'src/common/bases/exceptions/templates/not-found.exception';

/** Kode error saran (kontrak S4 §4 #37). FE memetakan pesan dari `code`, bukan `detail`. */

/** 404 `notFound`: saran tidak ada atau milik pengguna lain (tanpa membocorkan keberadaan). */
export const adviceNotFound = (): NotFoundException =>
  new NotFoundException('Advice not found.', 'id');
