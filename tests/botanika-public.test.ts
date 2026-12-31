import { describe, expect, it } from 'vitest';
import {
  BOTANIKA_CHECKED_DATE,
  BOTANIKA_NOT_AVAILABLE,
  BOTANIKA_PUBLIC_FACTS,
} from '../src/botanika-public.js';

describe('Botanika public data snapshot', () => {
  it('every fact has an official source link and a checked date', () => {
    expect(BOTANIKA_CHECKED_DATE).toMatch(/\d{4}/);
    expect(BOTANIKA_PUBLIC_FACTS.length).toBeGreaterThanOrEqual(5);
    for (const f of BOTANIKA_PUBLIC_FACTS) {
      expect(f.sourceUrl).toMatch(/^https:\/\/(www\.)?(botanika\.ai|x\.com\/botanika_sol)/);
      expect(f.detail.length).toBeGreaterThan(40);
    }
  });
  it('unavailable items are explicit and carry no invented live stats', () => {
    const joined = BOTANIKA_NOT_AVAILABLE.join(' ');
    expect(joined).toMatch(/no public API/i);
    expect(joined).toMatch(/NIMBUS price: not published/i);
    expect(joined).toMatch(/not deployed/i);
  });
  it('BONSAI not-deployed warning is present', () => {
    expect(BOTANIKA_PUBLIC_FACTS.some((f) => /not yet been deployed/i.test(f.detail))).toBe(true);
  });
});
