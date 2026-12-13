import { hasExplicitSgStreetOrBlock, isCuratedSingaporeLandmark, resolveIncidentMap, resolveSingaporeRailStation } from './sg-geocoder.js';

const smallNumbers = 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
const tens = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
const units = smallNumbers.slice(0, 9).join('|');
const underHundred = `(?:${tens.join('|')})(?:[- ](?:${units}))?|${smallNumbers.join('|')}`;
const addressNumber = new RegExp(
  `^(?<block>(?:blk|block)\\s+)?(?:(?<thousands>${units}) thousand(?: (?:and )?)?)?` +
  `(?:(?<hundreds>${units}) hundred(?: (?:and )?)?)?(?<rest>${underHundred})?` +
  `(?=(?:,\\s*|\\s+)\\p{L})(?!\\s+(?:and|${underHundred}|hundred|thousand)\\b)`, 'iu',
);

const malayDigits = 'kosong satu dua tiga empat lima enam tujuh lapan sembilan'.split(' ');
const digitWord = '(?:' + malayDigits.join('|') + ')';
const malayUnit = '(?:' + malayDigits.slice(1).join('|') + ')';
const malayCardinal = new RegExp(
  '^(?:blok|block|blk)\\s+(?:(seratus|' + malayUnit + ' ratus) ?)?' +
  '(?:(sepuluh|sebelas|' + malayUnit + ' belas)|(?:(' + malayUnit + ') puluh ?)?(' + malayUnit + ')?)?' +
  '(?=,?\\s+\\p{L})(?!,?\\s+(?:' + digitWord + '|belas|puluh|ratus|ribu)\\b)', 'iu');
const spokenBlock = new RegExp('^(?:blok|block|blk)\\s+(' + digitWord + '(?:,?\\s+' + digitWord + '){1,3})(?=,?\\s+\\p{L})', 'iu');

export function spokenAddressNumber(value) {
  // A Malay cardinal may precede a comma or run straight into the street.
  const cardinal = malayCardinal.exec(value);
  if (cardinal) {
    const [, hundred, teens, ten, unit] = cardinal;
    const digit = word => word ? malayDigits.indexOf(word.toLowerCase().split(' ')[0]) : 0;
    const high = /^seratus$/i.test(hundred) ? 1 : digit(hundred);
    const low = /^sepuluh$/i.test(teens) ? 10 : /^sebelas$/i.test(teens) ? 11
      : teens ? 10 + digit(teens) : 10 * digit(ten) + digit(unit);
    if (high || low) return { length: cardinal[0].length, value: 'Block ' + (100 * high + low) };
  }
  const digits = spokenBlock.exec(value);
  if (digits) {
    const number = digits[1].toLowerCase().split(/,?\s+/).map(word => malayDigits.indexOf(word)).join('');
    return { length: digits[0].length, value: 'Block ' + number };
  }
  const match = addressNumber.exec(value);
  if (!match) return null;
  const { block, thousands, hundreds, rest } = match.groups;
  const small = word => smallNumbers.indexOf(word?.toLowerCase()) + 1;
  const [first, second] = rest?.toLowerCase().split(/[- ]/) ?? [];
  const tensIndex = tens.indexOf(first);
  const amount = small(thousands) * 1000 + small(hundreds) * 100 +
    (tensIndex < 0 ? small(first) : (tensIndex + 2) * 10 + small(second));
  if (!amount) return null;
  return { length: match[0].length, value: `${block ?? ''}${amount}` };
}

export function normalizeSpokenAddress(value) {
  value = value.replace(/^blok\b/i, 'Block');
  const number = spokenAddressNumber(value);
  if (!number) return value.replace(/^((?:blk|block)\s+\d+[a-z]?),\s*/i, '$1 ');
  const address = number.value + value.slice(number.length).replace(/^,\s*/, ' ');
  return hasExplicitSgStreetOrBlock(address) || isCuratedSingaporeLandmark(address) ? address : value;
}

export function createSpfLocationResolver(options) {
  // The per-call projection retains results only for the current evidence revision.
  const lookup = { ...options, bypassCache: true };
  return async (value, kind) => {
    if (kind === 'station') return resolveSingaporeRailStation(value, lookup);
    const result = await resolveIncidentMap({ location: value }, lookup);
    const point = result.incident;
    if (point) return { label: point.label, latitude: point.lat, longitude: point.lon, precision: 'point' };
    const area = result.status === 'initial_area' && result.area;
    return area ? { label: area.label, latitude: area.lat, longitude: area.lon, precision: 'area' } : null;
  };
}

export function createSpfLocationProjection({ resolve = createSpfLocationResolver(), onChange }) {
  const current = new Map();

  return {
    update(field, fact, kind) {
      if (!kind || fact?.status !== 'confirmed') {
        current.delete(field);
        return undefined;
      }
      const existing = current.get(field);
      if (existing?.kind === kind && existing.revision === fact.revision) return existing.location;
      const request = { kind, revision: fact.revision };
      current.set(field, request);
      Promise.resolve().then(() => resolve(kind === 'station' ? fact.value : normalizeSpokenAddress(fact.value), kind)).then(result => {
        if (current.get(field) !== request || !Number.isFinite(result?.latitude) ||
            !Number.isFinite(result?.longitude)) return;
        request.location = { ...result, id: field };
        onChange();
      }).catch(() => {});
      return undefined;
    },
    clear(field) {
      if (field) current.delete(field);
      else current.clear();
    },
  };
}
