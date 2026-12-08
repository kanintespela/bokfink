/**
 * Whether every word of a question fits a short text, inflections forgiven.
 *
 * For finding pages by what they are about, where the words are few and the
 * person typing does not know which form the page uses: "säkerhetskopiering"
 * should find Säkerhetskopia, "bokslutet" Bokslut and "rapporten" Rapporter.
 * Swedish inflects at the end of a word, so two words are taken as the same
 * when they share a beginning of at least four letters - so that "bas" does
 * not find "basta" - and the shorter differs from it in at most its last two.
 * A word found anywhere inside the text counts too, so "kopia" still finds
 * Säkerhetskopia.
 *
 * Not for verifikat, where a near miss on a supplier's name is a wrong hit.
 */
export function matcharOrd(fraga: string, text: string): boolean {
  const ord = ordI(fraga);
  if (ord.length === 0) {
    return false;
  }
  const helText = folda(text);
  const textord = ordI(text);
  return ord.every(
    (sokt) => helText.includes(sokt) || textord.some((kand) => liknar(sokt, kand)),
  );
}

/**
 * The same word in another form: a shared beginning of at least four letters,
 * and the shorter word differing from it in at most its last two. The longer
 * may run on by a whole ending - "säkerhetskopi-ering" and "säkerhetskopi-a",
 * "bokslut-et" and "bokslut".
 */
function liknar(a: string, b: string): boolean {
  let gemensamt = 0;
  while (gemensamt < a.length && gemensamt < b.length && a[gemensamt] === b[gemensamt]) {
    gemensamt += 1;
  }
  return gemensamt >= 4 && gemensamt >= Math.min(a.length, b.length) - 2;
}

function ordI(text: string): string[] {
  return folda(text)
    .split(/[^a-z0-9]+/)
    .filter((del) => del.length > 0);
}

function folda(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}
