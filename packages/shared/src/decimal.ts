import Decimal from 'decimal.js';

Decimal.set({ precision: 20, rounding: Decimal.ROUND_HALF_UP });

export type DecimalInput = string | number | Decimal;

export function dec(value: DecimalInput): Decimal {
  return new Decimal(value);
}

export function formatMoney(value: DecimalInput, decimals = 2): string {
  return dec(value).toFixed(decimals);
}

export function formatQty(value: DecimalInput, decimals = 4): string {
  return dec(value).toFixed(decimals);
}

export function addDec(a: DecimalInput, b: DecimalInput): Decimal {
  return dec(a).plus(b);
}

export function subDec(a: DecimalInput, b: DecimalInput): Decimal {
  return dec(a).minus(b);
}

export function mulDec(a: DecimalInput, b: DecimalInput): Decimal {
  return dec(a).times(b);
}

export function divDec(a: DecimalInput, b: DecimalInput): Decimal {
  return dec(a).dividedBy(b);
}
