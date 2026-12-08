import { describe, expect, it } from 'vitest';

import { matcharOrd } from './ordmatchning';

describe('matcharOrd', () => {
  it('finds a page by another form of a word in its name', () => {
    expect(matcharOrd('säkerhetskopiering', 'Säkerhetskopia')).toBe(true);
    expect(matcharOrd('säkerhetskopior', 'Säkerhetskopia')).toBe(true);
    expect(matcharOrd('rapport', 'Rapporter')).toBe(true);
    expect(matcharOrd('rapporten', 'Rapporter')).toBe(true);
    expect(matcharOrd('rapporterna', 'Rapporter')).toBe(true);
    expect(matcharOrd('bokslutet', 'Förenklat årsbokslut bokslut')).toBe(true);
    expect(matcharOrd('kontoplanen', 'Kontoplan')).toBe(true);
    expect(matcharOrd('fakturor', 'faktura')).toBe(true);
  });

  it('finds a word anywhere inside the text, case and accents folded', () => {
    expect(matcharOrd('KOPIA', 'Säkerhetskopia')).toBe(true);
    expect(matcharOrd('arsbokslut', 'Förenklat årsbokslut')).toBe(true);
  });

  it('wants every word to fit', () => {
    expect(matcharOrd('eget kapital', 'Eget kapital')).toBe(true);
    expect(matcharOrd('eget moms', 'Eget kapital')).toBe(false);
  });

  it('does not take a short or a different word for the same', () => {
    expect(matcharOrd('bas', 'basta')).toBe(true); // inside it, which is allowed
    expect(matcharOrd('basta', 'bas')).toBe(false);
    expect(matcharOrd('inventering', 'inventarier')).toBe(false);
    expect(matcharOrd('moms', 'Representation')).toBe(false);
    expect(matcharOrd('', 'Rapporter')).toBe(false);
  });
});
