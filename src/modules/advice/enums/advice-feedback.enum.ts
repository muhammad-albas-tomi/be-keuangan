/** Umpan balik pengguna atas satu saran (F09-4, kontrak S4 §4). */
export enum AdviceFeedback {
  HELPFUL = 'helpful',
  NOT_HELPFUL = 'not_helpful',
}

export const ADVICE_FEEDBACKS: readonly AdviceFeedback[] =
  Object.values(AdviceFeedback);
