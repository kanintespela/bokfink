import { describe, expect, it } from 'vitest';

import type { Uuid } from '../id/uuidv7';
import { datum } from '../tid/datum';
import { arFrigjort, annulleradeId } from './frigjort';
import { koppla, sha256, skapaUnderlag } from './underlag';

const id = (n: number) =>
  `019b76da-a800-7000-8000-${String(n).padStart(12, '0')}` as Uuid;

const ORIGINAL = id(1);
const ANNULLERING = id(2);
const LEVANDE = id(3);

const verifikat = new Map<Uuid, { annullerar?: Uuid }>([
  [ORIGINAL, {}],
  [ANNULLERING, { annullerar: ORIGINAL }],
  [LEVANDE, {}],
]);

function underlagMed(...lankar: Uuid[]) {
  return lankar.reduce(
    (post, lank) => koppla(post, lank),
    skapaUnderlag({
      id: id(10),
      sha256: sha256('a'.repeat(64)),
      mime: 'image/jpeg',
      storlek: 10,
      filnamn: 'kvitto.jpg',
      tillagd: `${datum('2026-11-12')}T08:00:00.000Z`,
    }),
  );
}

describe('arFrigjort', () => {
  it('finds the verifikat an annulment points at', () => {
    expect([...annulleradeId(verifikat)]).toEqual([ORIGINAL]);
  });

  it('is free when it only belongs to an annulled verifikat and its reversal', () => {
    expect(arFrigjort(underlagMed(ORIGINAL, ANNULLERING), verifikat)).toBe(true);
    expect(arFrigjort(underlagMed(ORIGINAL), verifikat)).toBe(true);
  });

  it('is not free when it is attached to nothing', () => {
    expect(arFrigjort(underlagMed(), verifikat)).toBe(false);
  });

  it('is not free while a live verifikat or a draft also uses it', () => {
    expect(arFrigjort(underlagMed(ORIGINAL, ANNULLERING, LEVANDE), verifikat)).toBe(
      false,
    );
    expect(arFrigjort(underlagMed(ORIGINAL, id(99)), verifikat)).toBe(false);
  });

  it('is not free on a verifikat that was never annulled', () => {
    expect(arFrigjort(underlagMed(LEVANDE), verifikat)).toBe(false);
  });
});
