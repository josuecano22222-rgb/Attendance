// Arabic-aware search key: removes diacritics, unifies alif/ya/ta-marbuta/hamza forms, lowercases.
export function normalizeSearch(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/[إأآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[ؤ]/g, 'و')
    .replace(/[ئ]/g, 'ي')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}
