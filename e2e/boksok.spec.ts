import { expect, test, type Page } from '@playwright/test';

async function bokforFritt(page: Page, beskrivning: string, belopp: string) {
  await page.goto('/#frikontering');
  await page.getByLabel('Vad avser det?').fill(beskrivning);
  await page.getByLabel('Konto, rad 1').fill('4000');
  await page.getByLabel('Debet, rad 1').fill(belopp);
  await page.getByLabel('Konto, rad 2').fill('1930');
  await page.getByLabel('Kredit, rad 2').fill(belopp);
  await page.getByTestId('bokfor-fri').click();
  await expect(page.getByTestId('fri-besked')).toContainText('Bokfört');
}

/*
 * The search sits at the top of Mer, finds bookings by word and by amount,
 * opens the one chosen in the list, and keeps the question for the way back.
 */
test('finds a verifikat from Mer and opens it in the list', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-04-05T10:00:00+02:00') });
  await page.clock.resume();
  await bokforFritt(page, 'Foder, Lantmännen', '500');
  await bokforFritt(page, 'Spik, Byggmax', '1211,74');

  await page.goto('/#mer');
  const falt = page.getByLabel('Sök i boken');
  await expect(falt).toBeVisible();

  await falt.fill('lantmannen');
  const resultat = page.getByTestId('boksok-resultat');
  await expect(resultat.getByRole('button', { name: /A1/ })).toBeVisible();
  await expect(resultat.getByRole('button', { name: /A2/ })).toHaveCount(0);
  // The menu gives way to the results while searching.
  await expect(page.getByRole('heading', { name: 'Bokslut' })).toHaveCount(0);

  await falt.fill('1 211,74');
  await expect(resultat.getByRole('button', { name: /A2/ })).toBeVisible();
  await expect(resultat.getByRole('button', { name: /A1/ })).toHaveCount(0);
  await resultat.getByRole('button', { name: /A2/ }).click();

  const lista = page.getByTestId('verifikatlista');
  await expect(lista.getByRole('button', { name: /A2/ })).toHaveAttribute(
    'aria-expanded',
    'true',
  );

  await page.getByRole('button', { name: 'Tillbaka till sökningen' }).click();
  await expect(page.getByLabel('Sök i boken')).toHaveValue('1 211,74');
});

test('finds a page under Mer by what it is about, in any form', async ({ page }) => {
  await page.goto('/#mer');
  const falt = page.getByLabel('Sök i boken');
  const sidor = page.getByTestId('boksok-resultat');

  for (const [fraga, sida] of [
    ['rapporter', 'Rapporter'],
    ['resultaträkning', 'Rapporter'],
    ['säkerhetskopiering', 'Säkerhetskopia'],
    ['backup', 'Säkerhetskopia'],
    ['inventarier', 'Anläggningar'],
  ] as const) {
    await falt.fill(fraga);
    await expect(sidor.getByRole('button', { name: sida })).toBeVisible();
  }

  await falt.fill('säkerhetskopiering');
  await sidor.getByRole('button', { name: 'Säkerhetskopia' }).click();
  await expect(page).toHaveURL(/#sakerhetskopia$/);
});

test('opens Mer at the search, however far down the last view was', async ({ page }) => {
  // The kontoplan is the longest list in a new book.
  await page.goto('/#konton');
  // Scrolled again until it sticks: the list is drawn once the book is read.
  await expect
    .poll(() =>
      page.evaluate(() => {
        window.scrollTo(0, document.documentElement.scrollHeight);
        return window.scrollY;
      }),
    )
    .toBeGreaterThan(2000);

  await page
    .getByRole('navigation', { name: 'Vyer' })
    .getByRole('button', { name: 'Mer' })
    .click();
  await expect(page.getByLabel('Sök i boken')).toBeInViewport();
});
