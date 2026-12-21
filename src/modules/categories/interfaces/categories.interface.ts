import { CategoryKind } from '../enums/kind.enum';

export interface ICategories {
  name: string;
  kind: CategoryKind;
  monthlyLimit: number | null;
  archivedAt: Date | null;
}
