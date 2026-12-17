/** Money is handled as integer paise in code and numeric(14,2) in the database. */
export const toCents = (v: string | number) => Math.round(Number(v) * 100);
export const fromCents = (c: number) => (c / 100).toFixed(2);
export const num = (v: string | number) => Number(v);
