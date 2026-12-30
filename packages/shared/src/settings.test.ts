import { describe, it, expect } from 'vitest';
import {
  SETTING_DEFINITIONS,
  validateSettingValue,
  DEFAULT_ROLE_PERMISSIONS,
  PERMISSIONS,
  addDec,
  formatMoney,
} from './index';

describe('Shared Domain Specifications (Phase 0)', () => {
  it('defines all unique settings with valid defaults', () => {
    const ids = new Set<string>();
    expect(SETTING_DEFINITIONS.length).toBeGreaterThanOrEqual(55);

    for (const def of SETTING_DEFINITIONS) {
      expect(ids.has(def.id)).toBe(false);
      ids.add(def.id);
      const check = validateSettingValue(def, def.defaultValue);
      expect(check.ok).toBe(true);
    }
  });

  it('rejects invalid setting data types and enum values', () => {
    const boolDef = SETTING_DEFINITIONS.find((d) => d.id === 'WF.WARD_ORDERING')!;
    expect(validateSettingValue(boolDef, 'yes').ok).toBe(false);

    const enumDef = SETTING_DEFINITIONS.find((d) => d.id === 'INV.FEFO_MODE')!;
    expect(validateSettingValue(enumDef, 'RANDOM').ok).toBe(false);
    expect(validateSettingValue(enumDef, 'WARN').ok).toBe(true);
  });

  it('enforces segregation of duties in SA default permissions', () => {
    const saPerms = DEFAULT_ROLE_PERMISSIONS.SA;
    expect(saPerms).not.toContain(PERMISSIONS.POS_SALE_CREATE);
    expect(saPerms).not.toContain(PERMISSIONS.DISPENSE_PERFORM);
    expect(saPerms).not.toContain(PERMISSIONS.POS_SHIFT_OPERATE);
    expect(saPerms).not.toContain(PERMISSIONS.CONTROLLED_DRUG_OPERATE);
  });

  it('performs exact fixed-decimal money arithmetic without floating-point drift', () => {
    expect(formatMoney(addDec('0.1', '0.2'))).toBe('0.30');
    expect(formatMoney(addDec('1999.99', '0.01'))).toBe('2000.00');
  });
});
