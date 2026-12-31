/** "0.85×", with the decimal mark of the app's language. */
export function formatSpeed(speed: number, language: string): string {
  const value = speed.toLocaleString(language, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${value}×`;
}

/** "50%", for a 0 to 1 amount. */
export function formatReverb(reverb: number, language: string): string {
  return reverb.toLocaleString(language, { style: 'percent' });
}
