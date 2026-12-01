export type RentalIntakeMatterId = 'rental-registration' | 'rental-sublease';
export interface RentalIntakeData {
  fields: Record<string, string>;
  landlords: Record<string, string>[];
  tenants: Record<string, string>[];
  properties: Record<string, string>[];
  rents: Record<string, string>[];
}
export interface RentalIntakeIssue { path: string; label: string; message: string }
export interface RentalIntakeField {
  key: string; label: string; type?: 'text' | 'date' | 'number' | 'select';
  options?: Array<{ value: string; label: string }>;
}
export interface RentalIntakeGroup {
  key: keyof RentalIntakeData; label: string; fields: RentalIntakeField[]; repeatable: boolean;
}
export interface ParsedRentalWord { data: RentalIntakeData; issues: RentalIntakeIssue[]; warnings: string[] }
