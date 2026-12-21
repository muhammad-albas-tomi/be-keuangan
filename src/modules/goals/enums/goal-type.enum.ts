/** `GoalType` kontrak §3.2 (D-03, D-12): target tabungan atau batas belanja. */
export enum GoalType {
  SAVINGS = 'savings',
  SPENDING_CAP = 'spending_cap',
}

export const GOAL_TYPES: readonly GoalType[] = Object.values(GoalType);
