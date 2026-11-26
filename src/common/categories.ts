export const CATEGORIES = [
  'Food & drink',
  'Groceries',
  'Rent',
  'Utilities',
  'Transport',
  'Travel',
  'Entertainment',
  'Shopping',
  'Medical',
  'General',
  'Other',
] as const;

export type Category = (typeof CATEGORIES)[number];

export const isCategory = (v: string): v is Category =>
  (CATEGORIES as readonly string[]).includes(v);
