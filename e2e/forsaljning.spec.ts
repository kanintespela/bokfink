import { expect, test, type Page } from '@playwright/test';

/*
 * Invoices and receipts to a customer: written, shared as a PDF, and booked
 * when the money is in.
 */
async function fyllAvsandare(page: Page): Promise<void> {
  await page.getByLabel('Namn', { exact: true }).fill('Testgården');
  await page.getByLabel('Adress', { exact: true }).fill('Byvägen 1\n123 45 Byn');
  await page.getByLabel('Organisations- eller personnummer').fill('800101-0000');
  await page.getByLabel('Momsregistreringsnummer').fill('SE800101000001');
  await page.getByLabel('Bankgiro').fill('123-4567');
  await page.getByTestId('spara-avsandare').click();
  // The document form follows once the sender is saved; it has fields of the
  // same names.
  await expect(
    page.getByRole('heading', { name: /^Ny(tt)? (faktura|kvitto) A-1$/ }),
  ).toBeVisible();
}

async function fyllRad(page: Page, pris: string): Promise<void> {
  await page.getByLabel('Vad har sålts?').selectOption({ label: 'Försäljning av varor' });
  await page.getByLabel('Pris per styck, utan moms').fill(pris);
}

test('writes an invoice, hands out its PDF and books it when it is paid', async ({
  page,
}) => {
  await page.goto('/#mer');
  await page.getByRole('button', { name: 'Skapa faktura eller kvitto' }).click();
  await page.getByTestId('ny-faktura').click();
  await fyllAvsandare(page);

  await page.getByLabel('Namn', { exact: true }).fill('Kunden AB');
  await page.getByLabel('Adress', { exact: true }).fill('Gatan 2\n543 21 Stan');
  await page.getByLabel('Mejladress').fill('kund@example.com');
  await fyllRad(page, '1000');
  await expect(page.getByTestId('dokumentsumma')).toContainText('1 250,00 kr');
  await page.getByTestId('granska-dokument').click();
  await page.getByTestId('skapa-dokument').click();

  await expect(page.getByRole('heading', { name: 'Faktura A-1' })).toBeVisible();
  await expect(page.getByTestId('dokumentstatus')).toContainText('Obetald');
  await expect(page.getByTestId('kopiera-epost')).toContainText('kund@example.com');

  // A browser with no share sheet saves the file instead.
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'canShare', { value: undefined });
  });
  const nedladdning = page.waitForEvent('download');
  await page.getByTestId('skicka-dokument').click();
  expect((await nedladdning).suggestedFilename()).toBe('Faktura A-1 Testgården.pdf');

  await page.goto('/#attgora');
  await page.getByTestId('kundfakturor-vantar').click();
  await page.getByTestId('dokument-A-1').click();
  await page.getByTestId('bokfor-dokumentbetalning').click();
  await expect(page.getByTestId('dokumentstatus')).toContainText('Betald');
  await expect(page.getByText('Bokförd som A1.')).toBeVisible();
  await expect(page.getByTestId('skicka-dokument')).toHaveText(
    'Skicka kvitto på betalningen',
  );

  // The verifikat carries the document as its underlag.
  await page.goto('/#verifikat');
  await expect(page.locator('main')).toContainText('Faktura A-1, Kunden AB');
});

test('writes a receipt without a buyer, books it, and credits it', async ({ page }) => {
  await page.goto('/#forsaljning');
  await page.getByTestId('nytt-kvitto').click();
  await fyllAvsandare(page);
  await fyllRad(page, '100');
  await page.getByTestId('granska-dokument').click();
  await page.getByTestId('skapa-dokument').click();

  await expect(page.getByRole('heading', { name: 'Kvitto A-1' })).toBeVisible();
  await expect(page.getByTestId('dokumentstatus')).toContainText('Betald');

  await page.getByTestId('kreditera').click();
  await page.getByTestId('kreditera-ja').click();
  await expect(page.getByRole('heading', { name: 'Kreditfaktura A-2' })).toBeVisible();
  await expect(page.getByTestId('dokumentstatus')).toContainText('Att betala tillbaka');
  await page.getByTestId('bokfor-dokumentbetalning').click();
  await expect(page.getByTestId('dokumentstatus')).toContainText('Återbetald');
});
