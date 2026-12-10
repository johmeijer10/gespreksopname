// Testbank: modellen vergelijken op een testopname met bekende juiste tekst (géén klantopnames gebruiken).

// Woorden vergelijkbaar maken: kleine letters, zonder leestekens en accenten-verschillen in apostroffen.
export const words = (s) => String(s || '').toLowerCase().replace(/[’‘`]/g, "'").replace(/[^\p{L}\p{N}'\s-]/gu, ' ').replace(/(^|\s)'|'(\s|$)/g, ' ').split(/[\s-]+/).filter(Boolean);

/** Woordfoutpercentage (WER): (vervangen + weggelaten + toegevoegd) / aantal juiste woorden. */
export function wer(reference, hypothesis) {
  const R = words(reference), H = words(hypothesis);
  if (!R.length) return { wer: H.length ? 1 : 0, ref: 0, errors: H.length };
  let prev = Array.from({ length: H.length + 1 }, (_, j) => j);
  for (let i = 1; i <= R.length; i++) {
    const cur = [i];
    for (let j = 1; j <= H.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (R[i - 1] === H[j - 1] ? 0 : 1));
    prev = cur;
  }
  return { wer: prev[H.length] / R.length, ref: R.length, errors: prev[H.length] };
}
