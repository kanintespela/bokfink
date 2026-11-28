import { describe, expect, it } from 'vitest';

import type { Vridning } from './bild';
import { lasfel, lasRattVagUpp, type Ocrresultat } from './ocr';

describe('lasfel', () => {
  // The message from the iPhone that could not read a PDF's text.
  const motorn = new TypeError("undefined is not a function (near '...e of t...')");

  it('says what failed and what to do, in Swedish', () => {
    const fel = lasfel(motorn, 'application/pdf');
    expect(fel.message).toMatch(/^Appen kunde inte läsa texten i PDF:en\./);
    expect(fel.message).toContain('Underlaget är sparat');
  });

  it('keeps what the engine said, so it can be passed on', () => {
    const fel = lasfel(motorn, 'application/pdf');
    expect(fel.message).toContain(
      "(Tekniskt fel: undefined is not a function (near '...e of t...'))",
    );
    expect(fel.cause).toBe(motorn);
  });

  it('speaks of a picture when it was a picture', () => {
    expect(lasfel('ingen motor', 'image/jpeg').message).toMatch(
      /^Appen kunde inte läsa texten på bilden\..*Tekniskt fel: ingen motor/,
    );
  });
});

describe('lasRattVagUpp', () => {
  /** A reader that answers with a confidence per turn, and notes what it was asked. */
  function lasare(sakerhet: Partial<Record<Vridning, number>>, otrosklad = 30) {
    const fragor: string[] = [];
    const lasa = (vridning: Vridning, troskla: boolean): Promise<Ocrresultat> => {
      fragor.push(`${vridning}${troskla ? '' : ' otrosklad'}`);
      return Promise.resolve({
        text: `vriden ${vridning}${troskla ? '' : ' otrosklad'}`,
        sakerhet: troskla ? (sakerhet[vridning] ?? 20) : otrosklad,
      });
    };
    return { lasa, fragor };
  }

  it('reads an upright, readable picture once', async () => {
    const { lasa, fragor } = lasare({ 0: 84 });
    const ut = await lasRattVagUpp(lasa);
    expect(ut?.map((l) => l.text)).toEqual(['vriden 0']);
    expect(fragor).toEqual(['0']);
  });

  it('turns a receipt lying on its side, and stops at the first turn that reads', async () => {
    const { lasa, fragor } = lasare({ 0: 32, 90: 67, 270: 24, 180: 31 });
    const ut = await lasRattVagUpp(lasa);
    // 67 is below the threshold for a second reading, so the untouched
    // picture is read too - turned the same way.
    expect(ut?.map((l) => l.text)).toEqual(['vriden 90', 'vriden 90 otrosklad']);
    expect(fragor).toEqual(['0', '90', '90 otrosklad']);
  });

  it('finds the other side, and upside down, when the first turns do not read', async () => {
    expect(
      (await lasRattVagUpp(lasare({ 0: 30, 90: 25, 270: 75 }).lasa))?.[0]?.text,
    ).toBe('vriden 270');
    const uppochned = lasare({ 0: 35, 90: 22, 270: 24, 180: 80 });
    expect((await lasRattVagUpp(uppochned.lasa))?.map((l) => l.text)).toEqual([
      'vriden 180',
    ]);
    expect(uppochned.fragor).toEqual(['0', '90', '270', '180']);
  });

  it('keeps the picture as it is when no turn reads better', async () => {
    const { lasa, fragor } = lasare({ 0: 38, 90: 30, 270: 26, 180: 37 });
    const ut = await lasRattVagUpp(lasa);
    expect(ut?.map((l) => l.text)).toEqual(['vriden 0', 'vriden 0 otrosklad']);
    expect(fragor).toEqual(['0', '90', '270', '180', '0 otrosklad']);
  });

  it('says so when the picture cannot be prepared at all', async () => {
    expect(await lasRattVagUpp(() => Promise.resolve(undefined))).toBeUndefined();
  });
});
