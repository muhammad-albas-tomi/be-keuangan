import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EnvironmentVariables } from 'src/config/env.validation';
import {
  type PushSubscription as WebPushSubscription,
  type RequestOptions,
  sendNotification,
  WebPushError,
} from 'web-push';

/** Kredensial VAPID (kontrak S4 §10). `privateKey` RAHASIA: tidak pernah dicatat/dikembalikan. */
export interface VapidDetails {
  subject: string;
  publicKey: string;
  privateKey: string;
}

/**
 * Sumber VAPID untuk modul notifikasi. Env tervalidasi menjamin ketiga `VAPID_*` diisi bersama
 * atau kosong bersama; `null` = Web Push mati. Provider terpisah supaya e2e bisa menyalakan/mematikan
 * Web Push tanpa mengubah env proses.
 */
@Injectable()
export class VapidConfig {
  private readonly vapid: VapidDetails | null;

  constructor(config: ConfigService<EnvironmentVariables, true>) {
    const subject = config.get('VAPID_SUBJECT', { infer: true });
    const publicKey = config.get('VAPID_PUBLIC_KEY', { infer: true });
    const privateKey = config.get('VAPID_PRIVATE_KEY', { infer: true });
    this.vapid =
      subject && publicKey && privateKey
        ? { subject, publicKey, privateKey }
        : null;
  }

  details(): VapidDetails | null {
    return this.vapid;
  }
}

/**
 * Pengirim HTTP Web Push (token DI). Resolve dengan status HTTP balasan layanan push (2xx maupun
 * bukan); reject hanya untuk kegagalan tanpa balasan (jaringan, timeout, kunci langganan rusak).
 * E2e mengganti `send` supaya tidak ada jaringan.
 */
export abstract class PushSender {
  abstract send(
    subscription: WebPushSubscription,
    payload: string,
    options: RequestOptions,
  ): Promise<number>;
}

/** Implementasi produksi lewat pustaka `web-push` (enkripsi aes128gcm + header VAPID). */
@Injectable()
export class WebPushSender extends PushSender {
  async send(
    subscription: WebPushSubscription,
    payload: string,
    options: RequestOptions,
  ): Promise<number> {
    try {
      const { statusCode } = await sendNotification(
        subscription,
        payload,
        options,
      );
      return statusCode;
    } catch (error) {
      // `web-push` melempar `WebPushError` untuk setiap balasan non-2xx.
      if (error instanceof WebPushError) return error.statusCode;
      throw error;
    }
  }
}
