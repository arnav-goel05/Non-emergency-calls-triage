import crypto from 'node:crypto';
import {
  SINGAPORE_BOUNDS,
  SPF_STATION_DATASET,
  isWithinSingapore,
  nearbyStations,
} from './sg-stations.js';

const NOMINATIM_ENDPOINT = 'https://nominatim.openstreetmap.org/search';
const NOMINATIM_USER_AGENT = 'AtlasSPFIntakeDemo/1.0 (local-demo@atlas-spf.invalid)';
const DEFAULT_TIMEOUT_MS = 3500;
const DEFAULT_RATE_LIMIT_MS = 1100;
const MAX_CACHE_ENTRIES = 500;

// Curated Singapore planning areas for instant Initial area resolution.
const SG_PLANNING_AREAS = Object.freeze([
  {
    id: 'toa-payoh',
    label: 'Toa Payoh Central / HDB Hub',
    matchedAddress: 'Toa Payoh, Singapore',
    lat: 1.3328,
    lon: 103.8475,
    aliases: ['toa payoh central', 'toa payoh', 'lorong toa payoh', 'braddell'],
  },
  {
    id: 'bugis',
    label: 'Bugis / Rochor',
    matchedAddress: 'Bugis, Singapore',
    lat: 1.29911,
    lon: 103.85541,
    aliases: ['bugis', 'rochor', 'kampong glam', 'bras basah'],
  },
  {
    id: 'orchard',
    label: 'Orchard Road',
    matchedAddress: 'Orchard, Singapore',
    lat: 1.3039,
    lon: 103.832,
    aliases: ['orchard', 'somerset', 'dhoby ghaut', 'river valley'],
  },
  {
    id: 'tiong-bahru',
    label: 'Tiong Bahru',
    matchedAddress: 'Tiong Bahru, Singapore',
    lat: 1.28518,
    lon: 103.83331,
    aliases: ['tiong bahru'],
  },
  {
    id: 'ang-mo-kio',
    label: 'Ang Mo Kio Central',
    matchedAddress: 'Ang Mo Kio, Singapore',
    lat: 1.3694,
    lon: 103.8493,
    aliases: ['ang mo kio central', 'ang mo kio', 'amk central', 'amk'],
  },
  {
    id: 'tampines',
    label: 'Tampines Central',
    matchedAddress: 'Tampines, Singapore',
    lat: 1.3535,
    lon: 103.93968,
    aliases: ['tampines central', 'tampines'],
  },
  {
    id: 'raffles-place',
    label: 'Raffles Place / CBD',
    matchedAddress: 'Raffles Place, Singapore',
    lat: 1.2842,
    lon: 103.8517,
    aliases: ['raffles place', 'cbd', 'central business district', 'shenton way', 'tanjong pagar'],
  },
  {
    id: 'marina-bay',
    label: 'Marina Bay',
    matchedAddress: 'Marina Bay, Singapore',
    lat: 1.2834,
    lon: 103.8607,
    aliases: ['marina bay', 'bayfront', 'marina south'],
  },
  {
    id: 'jurong-east',
    label: 'Jurong East',
    matchedAddress: 'Jurong East, Singapore',
    lat: 1.3332,
    lon: 103.7423,
    aliases: ['jurong east', 'jurong gateway', 'jurong'],
  },
  {
    id: 'bishan',
    label: 'Bishan',
    matchedAddress: 'Bishan, Singapore',
    lat: 1.3507,
    lon: 103.8485,
    aliases: ['bishan', 'marymount'],
  },
  {
    id: 'bedok',
    label: 'Bedok Town Centre',
    matchedAddress: 'Bedok, Singapore',
    lat: 1.3236,
    lon: 103.9273,
    aliases: ['bedok town centre', 'bedok town center', 'bedok central', 'bedok north', 'bedok south', 'bedok'],
  },
  {
    id: 'clementi',
    label: 'Clementi Central',
    matchedAddress: 'Clementi, Singapore',
    lat: 1.315,
    lon: 103.7644,
    aliases: ['clementi central', 'clementi', 'west coast'],
  },
  {
    id: 'serangoon',
    label: 'Serangoon Central',
    matchedAddress: 'Serangoon, Singapore',
    lat: 1.3507,
    lon: 103.8722,
    aliases: ['serangoon central', 'serangoon', 'serangoon gardens'],
  },
  {
    id: 'novena',
    label: 'Novena / Newton',
    matchedAddress: 'Novena, Singapore',
    lat: 1.3204,
    lon: 103.8438,
    aliases: ['novena', 'newton', 'balestier'],
  },
  {
    id: 'outram',
    label: 'Outram / Chinatown',
    matchedAddress: 'Outram, Singapore',
    lat: 1.2805,
    lon: 103.84,
    aliases: ['outram', 'chinatown', 'cantonment', 'new bridge'],
  },
  {
    id: 'bukit-merah',
    label: 'Bukit Merah / Redhill',
    matchedAddress: 'Bukit Merah, Singapore',
    lat: 1.2847,
    lon: 103.817,
    aliases: ['bukit merah', 'redhill', 'henderson', 'telok blangah'],
  },
  {
    id: 'little-india',
    label: 'Little India',
    matchedAddress: 'Little India, Singapore',
    lat: 1.3066,
    lon: 103.8518,
    aliases: ['little india', 'farrer park', 'serangoon road'],
  },
  {
    id: 'woodlands',
    label: 'Woodlands',
    matchedAddress: 'Woodlands, Singapore',
    lat: 1.436,
    lon: 103.7865,
    aliases: ['woodlands', 'marsiling', 'admiralty'],
  },
  {
    id: 'yishun',
    label: 'Yishun',
    matchedAddress: 'Yishun, Singapore',
    lat: 1.4294,
    lon: 103.835,
    aliases: ['yishun', 'khatib'],
  },
  {
    id: 'punggol',
    label: 'Punggol',
    matchedAddress: 'Punggol, Singapore',
    lat: 1.4043,
    lon: 103.9025,
    aliases: ['punggol'],
  },
  {
    id: 'sengkang',
    label: 'Sengkang',
    matchedAddress: 'Sengkang, Singapore',
    lat: 1.3917,
    lon: 103.8951,
    aliases: ['sengkang'],
  },
  {
    id: 'hougang',
    label: 'Hougang',
    matchedAddress: 'Hougang, Singapore',
    lat: 1.3712,
    lon: 103.8925,
    aliases: ['hougang', 'kovan'],
  },
  {
    id: 'pasir-ris',
    label: 'Pasir Ris',
    matchedAddress: 'Pasir Ris, Singapore',
    lat: 1.373,
    lon: 103.9493,
    aliases: ['pasir ris'],
  },
  {
    id: 'bukit-timah',
    label: 'Bukit Timah',
    matchedAddress: 'Bukit Timah, Singapore',
    lat: 1.3294,
    lon: 103.8021,
    aliases: ['bukit timah', 'holland village'],
  },
  {
    id: 'bukit-batok',
    label: 'Bukit Batok',
    matchedAddress: 'Bukit Batok, Singapore',
    lat: 1.349,
    lon: 103.7496,
    aliases: ['bukit batok'],
  },
  {
    id: 'choa-chu-kang',
    label: 'Choa Chu Kang',
    matchedAddress: 'Choa Chu Kang, Singapore',
    lat: 1.3853,
    lon: 103.7443,
    aliases: ['choa chu kang', 'cck'],
  },
  {
    id: 'queenstown',
    label: 'Queenstown',
    matchedAddress: 'Queenstown, Singapore',
    lat: 1.2942,
    lon: 103.8061,
    aliases: ['queenstown', 'commonwealth', 'buona vista'],
  },
  {
    id: 'kallang',
    label: 'Kallang / Geylang',
    matchedAddress: 'Kallang, Singapore',
    lat: 1.3114,
    lon: 103.8714,
    aliases: ['kallang', 'geylang', 'lavender', 'paya lebar', 'aljunied'],
  },
  {
    id: 'marine-parade',
    label: 'Marine Parade / Katong',
    matchedAddress: 'Marine Parade, Singapore',
    lat: 1.302,
    lon: 103.9054,
    aliases: ['marine parade', 'katong', 'joo chiat', 'east coast'],
  },
  {
    id: 'sentosa',
    label: 'Sentosa',
    matchedAddress: 'Sentosa, Singapore',
    lat: 1.2494,
    lon: 103.8303,
    aliases: ['sentosa', 'harbourfront', 'vivocity'],
  },
  {
    id: 'changi',
    label: 'Changi',
    matchedAddress: 'Changi, Singapore',
    lat: 1.3644,
    lon: 103.9915,
    aliases: ['changi', 'changi airport', 'jewel changi'],
  },
]);

const PLANNING_AREA_BY_ID = new Map(SG_PLANNING_AREAS.map((area) => [area.id, area]));

// Curated verified Singapore HDB blocks & landmarks for deterministic <1 ms resolution.
export const SG_LANDMARKS = Object.freeze([
  {
    id: 'blk-183-toa-payoh-central',
    label: 'Blk 183 Toa Payoh Central',
    matchedAddress: 'Blk 183 Toa Payoh Central, Singapore 310183',
    lat: 1.33336,
    lon: 103.84887,
    areaId: 'toa-payoh',
    granularity: 'exact',
    houseNumbers: ['183'],
    aliases: [
      'blk 183 toa payoh central',
      'block 183 toa payoh central',
      '183 toa payoh central',
      'blk 183 toa payoh',
      'block 183 toa payoh',
      '183 toa payoh',
      '310183',
    ],
  },
  {
    id: 'blk-185-toa-payoh-central',
    label: 'Blk 185 Toa Payoh Central',
    matchedAddress: 'Blk 185 Toa Payoh Central, Singapore 310185',
    lat: 1.33298,
    lon: 103.84999,
    areaId: 'toa-payoh',
    granularity: 'exact',
    houseNumbers: ['185'],
    aliases: [
      'blk 185 toa payoh central',
      'block 185 toa payoh central',
      '185 toa payoh central',
      'blk 185 toa payoh',
      'block 185 toa payoh',
      '185 toa payoh',
      '310185',
    ],
  },
  {
    id: 'hdb-hub-toa-payoh',
    label: 'Toa Payoh Central / HDB Hub',
    matchedAddress: '480 Lorong 6 Toa Payoh, HDB Hub, Singapore 310480',
    lat: 1.3328,
    lon: 103.8475,
    areaId: 'toa-payoh',
    granularity: 'exact',
    houseNumbers: ['480'],
    aliases: ['hdb hub', 'toa payoh hub', 'toa payoh mrt', 'toa payoh mrt station', '480 lorong 6 toa payoh'],
  },
  {
    id: 'city-hall-mrt',
    label: 'City Hall MRT',
    matchedAddress: '150 North Bridge Road, City Hall MRT Station, Singapore 179100',
    // Mean WGS84 position of exits A–D from LTA DataMall Train Station Exit Point (July 2026).
    // https://datamall.lta.gov.sg/content/dam/datamall/datasets/Geospatial/TrainStationExit.zip
    lat: 1.29320593,
    lon: 103.85244081,
    granularity: 'exact',
    railStation: true,
    houseNumbers: ['150'],
    aliases: ['city hall mrt', 'city hall mrt station'],
  },
  {
    id: 'bugis-mrt',
    label: 'Bugis MRT',
    matchedAddress: 'Bugis MRT Station (EW12/DT14), Singapore',
    // Mean WGS84 position of Bugis exits in LTA DataMall Train Station Exit Point (July 2026).
    // https://datamall.lta.gov.sg/content/dam/datamall/datasets/Geospatial/TrainStationExit.zip
    lat: 1.29991437,
    lon: 103.85656190,
    granularity: 'exact',
    railStation: true,
    aliases: ['bugis mrt', 'bugis mrt station'],
  },
  {
    id: 'bugis-junction',
    label: 'Bugis Junction (200 Victoria St)',
    matchedAddress: '200 Victoria Street, Bugis Junction, Singapore 188021',
    lat: 1.29911,
    lon: 103.85541,
    areaId: 'bugis',
    granularity: 'exact',
    houseNumbers: ['200'],
    aliases: [
      'bugis junction',
      '200 victoria street',
      '200 victoria st',
      'bugis mrt',
      '188021',
    ],
  },
  {
    id: 'ion-orchard',
    label: 'ION Orchard / Orchard Road',
    matchedAddress: '2 Orchard Turn, ION Orchard, Singapore 238801',
    lat: 1.3039,
    lon: 103.832,
    areaId: 'orchard',
    granularity: 'exact',
    houseNumbers: ['2'],
    aliases: [
      'ion orchard',
      '2 orchard turn',
      'orchard mrt',
      'orchard mrt station',
      '238801',
    ],
  },
  {
    id: 'tiong-bahru-market',
    label: 'Tiong Bahru (Seng Poh Rd / Market)',
    matchedAddress: '30 Seng Poh Road, Tiong Bahru Market, Singapore 168898',
    lat: 1.28518,
    lon: 103.83331,
    areaId: 'tiong-bahru',
    granularity: 'exact',
    houseNumbers: ['30'],
    aliases: [
      'tiong bahru market',
      '30 seng poh road',
      '30 seng poh rd',
      'tiong bahru plaza',
      'tiong bahru mrt',
      '168898',
    ],
  },
  {
    id: 'amk-hub',
    label: 'Ang Mo Kio Hub (53 AMK Ave 3)',
    matchedAddress: '53 Ang Mo Kio Avenue 3, AMK Hub, Singapore 569933',
    lat: 1.3694,
    lon: 103.8493,
    areaId: 'ang-mo-kio',
    granularity: 'exact',
    houseNumbers: ['53'],
    aliases: [
      'amk hub',
      'ang mo kio hub',
      '53 ang mo kio ave 3',
      '53 ang mo kio avenue 3',
      '53 amk ave 3',
      '53 amk avenue 3',
      'ang mo kio mrt',
      'amk mrt',
      '569933',
    ],
  },
  {
    id: 'our-tampines-hub',
    label: 'Our Tampines Hub (1 Tampines Walk)',
    matchedAddress: '1 Tampines Walk, Our Tampines Hub, Singapore 528523',
    lat: 1.3535,
    lon: 103.93968,
    areaId: 'tampines',
    granularity: 'exact',
    houseNumbers: ['1'],
    aliases: [
      'our tampines hub',
      'tampines hub',
      '1 tampines walk',
      'tampines mrt',
      'tampines mall',
      '528523',
    ],
  },
  {
    id: 'raffles-place-mrt',
    label: 'Raffles Place',
    matchedAddress: '5 Raffles Place, Singapore 048618',
    lat: 1.2842,
    lon: 103.8517,
    areaId: 'raffles-place',
    granularity: 'exact',
    houseNumbers: ['5'],
    aliases: ['raffles place mrt', 'raffles place mrt station', 'one raffles place', '5 raffles place'],
  },
  {
    id: 'marina-bay-sands',
    label: 'Marina Bay',
    matchedAddress: '10 Bayfront Avenue, Marina Bay, Singapore 018956',
    lat: 1.2834,
    lon: 103.8607,
    areaId: 'marina-bay',
    granularity: 'exact',
    houseNumbers: ['10'],
    aliases: ['marina bay sands', '10 bayfront avenue', '10 bayfront ave', 'marina bay mrt', 'bayfront mrt'],
  },
  {
    id: 'jurong-east-jem',
    label: 'Jurong East MRT / JEM',
    matchedAddress: '50 Jurong Gateway Road, JEM, Singapore 608549',
    lat: 1.3332,
    lon: 103.7423,
    areaId: 'jurong-east',
    granularity: 'exact',
    houseNumbers: ['50'],
    aliases: ['jem', 'westgate', 'jurong east mrt', 'jurong east mrt station', '50 jurong gateway road', '608549'],
  },
  {
    id: 'bishan-junction-8',
    label: 'Bishan Junction 8',
    matchedAddress: '9 Bishan Place, Junction 8, Singapore 579837',
    lat: 1.3507,
    lon: 103.8485,
    areaId: 'bishan',
    granularity: 'exact',
    houseNumbers: ['9'],
    aliases: ['junction 8', 'bishan junction 8', 'bishan mrt', 'bishan mrt station', '9 bishan place', '579837'],
  },
  {
    id: 'bedok-mall',
    label: 'Bedok Mall / Bedok Town Centre',
    matchedAddress: '311 New Upper Changi Road, Bedok Mall, Singapore 467360',
    lat: 1.3236,
    lon: 103.9273,
    areaId: 'bedok',
    granularity: 'exact',
    houseNumbers: ['311'],
    aliases: ['bedok mall', 'bedok mrt', 'bedok mrt station', '311 new upper changi road', '467360'],
  },
  {
    id: 'clementi-mall',
    label: 'The Clementi Mall / Clementi Central',
    matchedAddress: '3155 Commonwealth Avenue West, The Clementi Mall, Singapore 129588',
    lat: 1.315,
    lon: 103.7644,
    areaId: 'clementi',
    granularity: 'exact',
    houseNumbers: ['3155'],
    aliases: [
      'the clementi mall',
      'clementi mall',
      'clementi mrt',
      'clementi mrt station',
      '3155 commonwealth avenue west',
      '129588',
    ],
  },
]);

// Uncertainty patterns that MUST refuse pinning and flag needsReview.
const UNCERTAINTY_PATTERNS = [
  /\b(?:not\s+sure|unsure|uncertain|unclear|unknown|no\s+idea)\b/i,
  /\b(?:don'?t\s+know|dont\s+know|can'?t\s+remember|cant\s+remember|forgot)\b/i,
  /\b(?:maybe|perhaps|possibly|probably|might\s+be|could\s+be|i\s+think|think\s+it'?s|i\s+guess)\b/i,
  /\b(?:somewhere|someplace)\b/i,
  /\b(?:around\s+(?:here|there)|near\s+(?:here|there)|over\s+(?:here|there)|nearby)\b/i,
  /\b(?:blk|block)\s*\d+[a-z]?\s+or\s+(?:(?:blk|block)\s*)?\d+[a-z]?\b/i,
  /\bor\b/i,
];

const GENERIC_PLACE_TOKENS = new Set([
  'at',
  'in',
  'on',
  'by',
  'near',
  'outside',
  'inside',
  'behind',
  'beside',
  'next',
  'to',
  'across',
  'from',
  'front',
  'of',
  'the',
  'a',
  'an',
  'my',
  'our',
  'this',
  'that',
  'some',
  'mrt',
  'lrt',
  'station',
  'train',
  'bus',
  'stop',
  'interchange',
  'coffeeshop',
  'coffee',
  'shop',
  'kopitiam',
  'hawker',
  'centre',
  'center',
  'food',
  'court',
  'void',
  'deck',
  'lift',
  'lobby',
  'corridor',
  'staircase',
  'stairwell',
  'stairs',
  'carpark',
  'car',
  'park',
  'parking',
  'lot',
  'mall',
  'shopping',
  'store',
  'mart',
  'clinic',
  'playground',
  'junction',
  'traffic',
  'light',
  'road',
  'rd',
  'street',
  'st',
  'avenue',
  'ave',
  'block',
  'blk',
  'hdb',
  'flat',
  'unit',
  'apartment',
  'house',
  'home',
  'building',
  'downstairs',
  'upstairs',
  'here',
  'there',
  'singapore',
  'sg',
  'area',
  'neighbourhood',
  'neighborhood',
  'estate',
  'town',
]);

// Per-fetcher cache and in-flight maps so test stub fetchers stay isolated and concurrent identical queries deduplicate.
const fetcherCaches = new WeakMap();
const fetcherInFlight = new WeakMap();
let lastDefaultNominatimAt = 0;
let rateLimitChain = Promise.resolve();

function getCacheForFetcher(fetcher) {
  let cache = fetcherCaches.get(fetcher);
  if (!cache) {
    cache = new Map();
    fetcherCaches.set(fetcher, cache);
  }
  return cache;
}

function getInFlightForFetcher(fetcher) {
  let inFlight = fetcherInFlight.get(fetcher);
  if (!inFlight) {
    inFlight = new Map();
    fetcherInFlight.set(fetcher, inFlight);
  }
  return inFlight;
}

export function clearGeocodeCache(fetcher = globalThis.fetch) {
  fetcherCaches.delete(fetcher);
  fetcherInFlight.delete(fetcher);
}

function normalizeText(value) {
  if (typeof value !== 'string') return '';
  return value
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^\p{L}\p{N}#\s-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripUnitAndQualifiers(normalized) {
  return normalized
    .replace(/#\d+[a-z]?-\d+[a-z]?/gi, ' ')
    .replace(/\b(?:unit|level|lvl|floor|flr|storey)\s*[#a-z0-9-]+\b/gi, ' ')
    .replace(/\b(?:lift\s+lobby\s*[a-z0-9]?|void\s+deck|carpark|car\s+park|ground\s+floor|staircase)\b/gi, ' ')
    .replace(/\bsingapore\s+(\d{6})\b/gi, '$1')
    .replace(/\bsingapore\b/gi, ' ')
    .replace(/^(?:at|in|on|outside|inside|in\s+front\s+of|beside|behind|near)\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const ROAD_NUMBER_PREFIXES = new Set([
  'avenue',
  'ave',
  'lorong',
  'lor',
  'street',
  'st',
  'road',
  'rd',
  'drive',
  'dr',
  'walk',
  'link',
  'lane',
  'crescent',
  'cres',
  'close',
  'terrace',
  'ring',
  'way',
  'place',
  'junction',
  'exit',
  'gate',
  'lobby',
  'level',
  'lvl',
  'floor',
  'flr',
  'storey',
  'unit',
  'tower',
  'terminal',
  'sector',
  'zone',
  'phase',
  'stage',
  'wing',
]);

const NON_ADDRESS_NUMBER_PREFIXES = new Set([
  'bus',
  'service',
  'route',
  'stop',
  'lot',
  'bay',
  'counter',
  'table',
  'car',
  'platform',
  'mrt',
  'lrt',
  'shop',
  'room',
  'flat',
  'door',
  'lift',
  'booth',
  'stall',
  'near',
]);

const NON_ADDRESS_FOLLOWING_TOKENS = new Set([
  'doors',
  'door',
  'levels',
  'level',
  'floors',
  'floor',
  'storeys',
  'storey',
  'shops',
  'shop',
  'stores',
  'store',
  'units',
  'unit',
  'steps',
  'step',
  'meters',
  'meter',
  'metres',
  'metre',
  'km',
  'm',
  'mins',
  'min',
  'minutes',
  'minute',
  'secs',
  'sec',
  'seconds',
  'second',
  'blocks',
  'from',
  'to',
  'away',
  'down',
  'up',
  'past',
  'off',
  'near',
  'beside',
  'behind',
  'opposite',
  'across',
  'around',
  'towards',
  'toward',
  'along',
  'shelter',
  'stop',
  'eleven',
  'people',
  'men',
  'women',
  'guys',
  'persons',
  'cars',
  'vehicles',
]);

function extractStreetOrBlockNumbers(rawText) {
  const normalized = normalizeText(rawText);
  // Ignore unit numbers (#08-142), floor/unit qualifiers, and 6-digit SG postal codes.
  const sanitized = normalized
    .replace(/#\d+[a-z]?-\d+[a-z]?/gi, ' ')
    .replace(/\b(?:unit|level|lvl|floor|flr|storey)\s*[#a-z0-9-]+\b/gi, ' ')
    .replace(/\b\d{6}\b/g, ' ');

  const matches = [];
  const blockPattern = /\b(?:blk|block)\s*(\d+[a-z]?)\b/gi;
  let match;
  while ((match = blockPattern.exec(sanitized)) !== null) {
    matches.push(match[1].toLowerCase());
  }

  // Scan cleaned tokens for `<number> <street/place word>` at start OR mid-string (e.g. "at 150 Orchard Road",
  // "Bugis, 400 Victoria Street"), skipping trailing road designators, bus numbers, and relative distances.
  const tokens = stripUnitAndQualifiers(sanitized).split(/\s+/).filter(Boolean);
  for (let i = 0; i < tokens.length - 1; i += 1) {
    const token = tokens[i];
    if (!/^\d{1,4}[a-z]?$/i.test(token)) continue;
    const prev = i > 0 ? tokens[i - 1] : '';
    const next = tokens[i + 1];
    if (prev === 'blk' || prev === 'block') continue;
    if (ROAD_NUMBER_PREFIXES.has(prev) || NON_ADDRESS_NUMBER_PREFIXES.has(prev)) continue;
    if (NON_ADDRESS_FOLLOWING_TOKENS.has(next)) continue;
    if (/^\d+m$/i.test(token)) continue;
    if (/^[a-z]/i.test(next)) {
      matches.push(token.toLowerCase());
    }
  }

  return [...new Set(matches)];
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function containsWholePhrase(haystack, needle) {
  if (!haystack || !needle) return false;
  const pattern = new RegExp(`(?:^|\\s)${escapeRegExp(needle)}(?:$|\\s)`, 'i');
  return pattern.test(haystack);
}

function extractFieldReport(field) {
  if (!field) return null;
  if (typeof field === 'string') {
    const text = field.trim();
    return text ? { text, status: 'reported', evidence: null, source: null, uncertain: false } : null;
  }
  if (typeof field === 'object') {
    const raw = field.value ?? field.text ?? '';
    const text = typeof raw === 'string' ? raw.trim() : '';
    if (!text) return null;
    return {
      text,
      status: typeof field.status === 'string' ? field.status : 'reported',
      evidence: typeof field.evidence === 'string' && field.evidence.trim() ? field.evidence.trim() : null,
      source: field.source && typeof field.source === 'object' ? field.source : null,
      uncertain: Boolean(
        field.uncertain ||
          field.needsClarification ||
          field.status === 'uncertain' ||
          field.status === 'needs-clarification',
      ),
    };
  }
  return null;
}

function getIncidentFields(incident) {
  if (!incident || typeof incident !== 'object') return {};
  return incident.fields && typeof incident.fields === 'object' ? incident.fields : incident;
}

export function isUncertainLocationText(text) {
  if (typeof text !== 'string') return true;
  const trimmed = text.trim();
  if (!trimmed) return true;
  if (UNCERTAINTY_PATTERNS.some((pattern) => pattern.test(trimmed))) return true;

  const cleaned = stripUnitAndQualifiers(normalizeText(trimmed));
  if (!cleaned) return true;
  const tokens = cleaned.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;
  // Valid 6-digit Singapore postal code (e.g., "310183" or "Singapore 310183") is specific.
  if (tokens.some((token) => /^\d{6}$/.test(token))) return false;
  // Refuse strings with only generic place words and/or a bare block number (e.g. "Blk 183", "Block 183A void deck").
  if (tokens.every((token) => GENERIC_PLACE_TOKENS.has(token) || /^\d{1,4}[a-z]?$/i.test(token))) {
    return true;
  }
  return false;
}

function matchPlanningArea(rawText) {
  const normalized = stripUnitAndQualifiers(normalizeText(rawText));
  if (!normalized) return null;

  let best = null;
  let bestLen = 0;
  for (const area of SG_PLANNING_AREAS) {
    for (const alias of area.aliases) {
      if (alias.length > bestLen && containsWholePhrase(normalized, alias)) {
        best = area;
        bestLen = alias.length;
      }
    }
  }
  return best;
}

function isPureAreaPhrase(rawText, matchedArea) {
  if (!matchedArea) return false;
  const cleaned = stripUnitAndQualifiers(normalizeText(rawText))
    .replace(/\b(?:area|district|neighbourhood|neighborhood|estate|region|vicinity|town|central)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return false;

  for (const alias of matchedArea.aliases) {
    if (cleaned === alias) return true;
  }
  // Also allow e.g. "toa payoh central" where "central" was stripped above -> "toa payoh".
  const strippedAliases = matchedArea.aliases.map((alias) =>
    alias.replace(/\b(?:area|district|neighbourhood|neighborhood|estate|region|vicinity|town|central)\b/gi, ' ').replace(/\s+/g, ' ').trim(),
  );
  return strippedAliases.includes(cleaned);
}

export function isPurePlanningAreaText(rawText) {
  if (typeof rawText !== 'string' || !rawText.trim()) return false;
  const matched = matchPlanningArea(rawText);
  return Boolean(matched && isPureAreaPhrase(rawText, matched));
}

const SUB_UNIT_SEGMENT_RE =
  /^(?:#\d+[a-z]?-\d+[a-z]?|(?:unit|level|lvl|floor|flr|storey)\s*[#a-z0-9-]+|lift\s+lobby(?:\s+[a-z0-9-]+)?|lobby\s+[a-z0-9-]+|void\s+deck|car\s*park|ground\s+floor|staircase|stairwell|corridor|flat|apartment|entrance|side\s+entrance|back\s+entrance|main\s+entrance)$/i;

const INLINE_SUB_UNIT_RE =
  /(?:,\s*|\s+)(#\d+[a-z]?-\d+[a-z]?|(?:unit|level|lvl|floor|flr|storey)\s*[#a-z0-9-]+|lift\s+lobby(?:\s+[a-z0-9-]+)?|void\s+deck|ground\s+floor)\s*$/i;

const NAMED_SG_ROAD_SUFFIX_RE =
  /\b([a-z]+(?:\s+[a-z]+){0,3})\s+(road|rd|street|st|avenue|ave|drive|dr|boulevard|blvd|crescent|cres|terrace|quay)\b/i;

const NAMED_SG_LORONG_RE = /\b(?:lorong|lor)\s+(?:\d+[a-z]?|[a-z]+)\s+[a-z]+/i;

const NON_STREET_MODIFIER_TOKENS = new Set([
  'back',
  'side',
  'front',
  'main',
  'service',
  'access',
  'near',
  'close',
  'central',
  'meeting',
  'way',
  'turn',
  'place',
  'left',
  'right',
  'upper',
  'lower',
  'inner',
  'outer',
  'small',
  'narrow',
  'private',
  'public',
  'exit',
  'entry',
  'loading',
  'alley',
  'path',
  'walkway',
  'driveway',
  'out',
  'up',
  'down',
  'opposite',
  'across',
  'next',
  'around',
  'towards',
  'toward',
  'along',
]);

const RELATIVE_PROXIMITY_PREFIX_RE =
  /^(?:\d{1,4}(?:\s*(?:m|km|metres?|meters?|mins?|minutes?|doors?|shops?|stores?|levels?|floors?|storeys?|steps?)|m|km)\s+(?:from|away|down|up|past|off|to)|(?:close\s+to|turn\s+(?:left|right)|way\s+out|near|next\s+to|opposite|behind|beside|along|across\s+from|from)\s+)\b/i;

const NUMBERED_SG_ROAD_RE =
  /(?:^|\s)(?:([a-z]+)\s+)?(\d{1,4}[a-z]?)\s+(?:(?:lorong|lor)\s+(?:\d+[a-z]?|[a-z]+)|([a-z]+(?:\s+[a-z]+){0,3})\s+(?:road|rd|street|st|avenue|ave|drive|dr|boulevard|blvd|crescent|cres|terrace|quay|walk|place|turn|lane|link|close|way|ring|parkway|pkwy))\b/i;

function isNamedSingaporeRoad(rawAddress) {
  const normalized = normalizeText(rawAddress);
  if (!normalized) return false;
  if (RELATIVE_PROXIMITY_PREFIX_RE.test(normalized)) {
    return false;
  }
  if (NAMED_SG_LORONG_RE.test(normalized)) {
    const tokens = normalized.split(/\s+/).filter(Boolean);
    return tokens.some(
      (t) => !GENERIC_PLACE_TOKENS.has(t) && !NON_STREET_MODIFIER_TOKENS.has(t) && !/^\d+[a-z]?$/i.test(t),
    );
  }
  const match = normalized.match(NAMED_SG_ROAD_SUFFIX_RE);
  if (!match) return false;
  const prefixTokens = match[1].split(/\s+/).filter(Boolean);
  if (prefixTokens.length === 0) return false;
  if (prefixTokens.some((t) => NON_ADDRESS_FOLLOWING_TOKENS.has(t))) {
    return false;
  }
  const lastPrefix = prefixTokens[prefixTokens.length - 1];
  if (GENERIC_PLACE_TOKENS.has(lastPrefix) || NON_STREET_MODIFIER_TOKENS.has(lastPrefix)) {
    return false;
  }
  return prefixTokens.some((t) => !GENERIC_PLACE_TOKENS.has(t) && !NON_STREET_MODIFIER_TOKENS.has(t));
}

export function hasExplicitSgStreetOrBlock(rawAddress) {
  const normalized = normalizeText(rawAddress);
  if (!normalized || RELATIVE_PROXIMITY_PREFIX_RE.test(normalized)) return false;
  const sanitized = normalized
    .replace(/#\d+[a-z]?-\d+[a-z]?/gi, ' ')
    .replace(/\b(?:unit|level|lvl|floor|flr|storey)\s*[#a-z0-9-]+\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!sanitized) return false;

  // 1. 6-digit Singapore postal code
  if (/\b\d{6}\b/.test(sanitized)) return true;

  // 2. Concrete Blk/Block + block number
  if (/\b(?:blk|block)\s*\d{1,4}[a-z]?\b/i.test(sanitized)) return true;

  // 3. Recognized SG road suffix or Lorong with leading house/block number
  const roadMatch = sanitized.match(NUMBERED_SG_ROAD_RE);
  if (roadMatch) {
    const prevWord = (roadMatch[1] || '').toLowerCase();
    const numToken = (roadMatch[2] || '').toLowerCase();
    const roadPrefix = (roadMatch[3] || '').trim();
    const validPrev =
      !prevWord || (!ROAD_NUMBER_PREFIXES.has(prevWord) && !NON_ADDRESS_NUMBER_PREFIXES.has(prevWord));
    if (validPrev && !/^\d+m$/i.test(numToken)) {
      if (!roadPrefix) {
        // Matched numbered Lorong (e.g. "480 Lorong 6 Toa Payoh")
        return true;
      }
      const prefixTokens = roadPrefix.split(/\s+/).filter(Boolean);
      const lastPrefix = prefixTokens[prefixTokens.length - 1] || '';
      if (
        prefixTokens.length > 0 &&
        !prefixTokens.some((t) => NON_ADDRESS_FOLLOWING_TOKENS.has(t)) &&
        !GENERIC_PLACE_TOKENS.has(lastPrefix) &&
        !NON_STREET_MODIFIER_TOKENS.has(lastPrefix) &&
        prefixTokens.some((t) => !GENERIC_PLACE_TOKENS.has(t) && !NON_STREET_MODIFIER_TOKENS.has(t))
      ) {
        return true;
      }
    }
  }

  // 4. Planning area directly preceded by a block/house number (e.g. "183 Toa Payoh Central", "402 Ang Mo Kio")
  const matchedArea = matchPlanningArea(sanitized);
  if (matchedArea) {
    for (const alias of matchedArea.aliases) {
      const areaMatch = sanitized.match(
        new RegExp(`(?:^|\\s)(?:([a-z]+)\\s+)?(\\d{1,4}[a-z]?)\\s+${escapeRegExp(alias)}(?:$|\\s)`, 'i'),
      );
      if (areaMatch) {
        const prevWord = (areaMatch[1] || '').toLowerCase();
        const numToken = (areaMatch[2] || '').toLowerCase();
        if (
          !/^\d+m$/i.test(numToken) &&
          (!prevWord || (!ROAD_NUMBER_PREFIXES.has(prevWord) && !NON_ADDRESS_NUMBER_PREFIXES.has(prevWord)))
        ) {
          return true;
        }
      }
    }
  }

  return false;
}

/**
 * Detect when a unitOrLandmark field actually contains a specific Singapore address
 * (e.g. "Block 183 Toa Payoh Central, Lift Lobby B" or "200 Victoria Street, #02-11")
 * and split out the address vs. sub-building unit/lobby cleanly.
 * Returns null for pure units/lobbies, generic directional phrases, pure planning areas,
 * or uncertain/ambiguous strings.
 */
export function extractPromotableAddressFromUnit(rawText) {
  if (typeof rawText !== 'string') return null;
  const trimmed = rawText.trim();
  if (!trimmed || isUncertainLocationText(trimmed)) return null;

  const addressSegments = [];
  const unitSegments = [];

  if (trimmed.includes(',')) {
    for (const rawPart of trimmed.split(',')) {
      const part = rawPart.trim();
      if (!part) continue;
      if (SUB_UNIT_SEGMENT_RE.test(part)) {
        unitSegments.push(part);
      } else {
        addressSegments.push(part);
      }
    }
  } else {
    addressSegments.push(trimmed);
  }

  let address = addressSegments.join(', ').trim();
  const inlineUnits = [];
  while (address) {
    const match = address.match(INLINE_SUB_UNIT_RE);
    if (!match) break;
    inlineUnits.unshift(match[1].trim());
    address = address.slice(0, match.index).replace(/,\s*$/, '').trim();
  }

  if (
    !address ||
    isUncertainLocationText(address) ||
    isPurePlanningAreaText(address) ||
    RELATIVE_PROXIMITY_PREFIX_RE.test(normalizeText(address))
  ) {
    return null;
  }

  const curatedMatch = matchCuratedLandmark(address);
  const hasExplicitStreetOrBlock = hasExplicitSgStreetOrBlock(address);
  const namedRoad = !hasExplicitStreetOrBlock && !curatedMatch && isNamedSingaporeRoad(address);

  if (!hasExplicitStreetOrBlock && !curatedMatch && !namedRoad) {
    return null;
  }

  const allUnits = [...inlineUnits, ...unitSegments].filter(Boolean);
  return {
    address,
    unit: allUnits.length > 0 ? allUnits.join(', ') : null,
    hasExplicitStreetOrBlock,
    isCuratedLandmark: Boolean(curatedMatch),
  };
}

function matchCuratedLandmark(rawText) {
  const normalized = normalizeText(rawText);
  const cleaned = stripUnitAndQualifiers(normalized);
  if (!cleaned) return null;

  const spokenNumbers = extractStreetOrBlockNumbers(rawText);

  let best = null;
  let bestLen = 0;

  for (const entry of SG_LANDMARKS) {
    // If the caller gave a specific street/block number (e.g. "Blk 402 Ang Mo Kio" or "150 Orchard Road")
    // that does NOT match this curated entry's block/house number, do NOT hijack it to a different landmark.
    if (spokenNumbers.length > 0) {
      const allowed = new Set(entry.houseNumbers ?? []);
      const hasConflictingNumber = spokenNumbers.some((num) => !allowed.has(num));
      if (hasConflictingNumber) continue;
    }

    for (const alias of entry.aliases) {
      if (alias.length > bestLen && (containsWholePhrase(cleaned, alias) || containsWholePhrase(normalized, alias))) {
        best = entry;
        bestLen = alias.length;
      }
    }
  }

  return best;
}

export function isCuratedSingaporeLandmark(value) {
  const landmark = matchCuratedLandmark(value);
  return landmark?.aliases.includes(normalizeText(value)) ?? false;
}

function looksSpecificEnoughForNominatim(rawText) {
  const normalized = stripUnitAndQualifiers(normalizeText(rawText));
  if (!normalized || normalized.length < 3) return false;
  const tokens = normalized.split(/\s+/).filter(Boolean);
  if (tokens.every((token) => GENERIC_PLACE_TOKENS.has(token))) return false;
  return true;
}

async function waitForRateLimit(minIntervalMs) {
  if (minIntervalMs <= 0) return;
  const ticket = rateLimitChain.then(async () => {
    const now = Date.now();
    const waitMs = Math.max(0, lastDefaultNominatimAt + minIntervalMs - now);
    if (waitMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
    lastDefaultNominatimAt = Date.now();
  });
  rateLimitChain = ticket.catch(() => {});
  await ticket;
}

function isAcceptableNominatimHit(hit) {
  if (!hit || typeof hit !== 'object') return false;
  const lat = Number(hit.lat);
  const lon = Number(hit.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  if (!isWithinSingapore({ lat, lon })) return false;

  const countryCode = hit.address?.country_code?.toLowerCase();
  if (countryCode && countryCode !== 'sg') return false;

  // Reject country/city-state level hits ("Singapore") regardless of OSM class/type so we never drop a guessed pin.
  if (hit.addresstype === 'country' || hit.type === 'country') return false;
  if (typeof hit.display_name === 'string' && normalizeText(hit.display_name) === 'singapore') {
    return false;
  }
  if (
    typeof hit.name === 'string' &&
    normalizeText(hit.name) === 'singapore' &&
    (hit.addresstype === 'city' || hit.type === 'city' || hit.type === 'administrative')
  ) {
    return false;
  }

  return true;
}

async function queryNominatim(query, { fetcher, timeoutMs, minIntervalMs, bypassCache, railStation = false }) {
  const cacheKey = (railStation ? 'rail-station:' : '') + normalizeText(query);
  const cache = getCacheForFetcher(fetcher);
  const inFlight = getInFlightForFetcher(fetcher);
  if (!bypassCache) {
    if (cache.has(cacheKey)) return cache.get(cacheKey);
    if (inFlight.has(cacheKey)) return inFlight.get(cacheKey);
  }

  const runLookup = async () => {
    const effectiveInterval =
      minIntervalMs !== undefined
        ? minIntervalMs
        : fetcher === globalThis.fetch
          ? DEFAULT_RATE_LIMIT_MS
          : 0;

    await waitForRateLimit(effectiveInterval);

    if (!bypassCache && cache.has(cacheKey)) {
      return cache.get(cacheKey);
    }

    const searchText = /\bsingapore\b/i.test(query) ? query : `${query}, Singapore`;
    const url = new URL(NOMINATIM_ENDPOINT);
    url.searchParams.set('format', 'jsonv2');
    url.searchParams.set('countrycodes', 'sg');
    url.searchParams.set(
      'viewbox',
      `${SINGAPORE_BOUNDS.minLon},${SINGAPORE_BOUNDS.minLat},${SINGAPORE_BOUNDS.maxLon},${SINGAPORE_BOUNDS.maxLat}`,
    );
    url.searchParams.set('bounded', '1');
    url.searchParams.set('addressdetails', '1');
    url.searchParams.set('limit', '3');
    url.searchParams.set('q', searchText);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs ?? DEFAULT_TIMEOUT_MS);

    try {
      const response = await fetcher(url.toString(), {
        method: 'GET',
        headers: {
          'User-Agent': NOMINATIM_USER_AGENT,
          Accept: 'application/json',
        },
        signal: controller.signal,
      });

      if (!response || !response.ok) {
        return { ok: false, unavailable: true, hit: null };
      }

      const payload = await response.json();
      const hits = Array.isArray(payload) ? payload : [];
      const hit = hits.find(candidate => isAcceptableNominatimHit(candidate) &&
        (!railStation || isMatchingRailStation(candidate, query))) ?? null;
      const outcome = { ok: true, unavailable: false, hit };

      if (!bypassCache) {
        if (cache.size >= MAX_CACHE_ENTRIES) {
          const oldestKey = cache.keys().next().value;
          if (oldestKey !== undefined) cache.delete(oldestKey);
        }
        cache.set(cacheKey, outcome);
      }

      return outcome;
    } catch {
      return { ok: false, unavailable: true, hit: null };
    } finally {
      clearTimeout(timer);
    }
  };

  if (bypassCache) {
    return runLookup();
  }

  const pending = runLookup().finally(() => {
    if (inFlight.get(cacheKey) === pending) {
      inFlight.delete(cacheKey);
    }
  });
  inFlight.set(cacheKey, pending);
  return pending;
}

function railStationName(value) {
  return normalizeText(value).replace(/\b(?:mrt|station)\b/g, '').trim();
}

function isMatchingRailStation(hit, query) {
  const category = hit.category ?? hit.class;
  const name = hit.name ?? hit.display_name?.split(',')[0] ?? '';
  return category === 'railway' && ['station', 'halt'].includes(hit.type) &&
    railStationName(name) === railStationName(query);
}

export async function resolveSingaporeRailStation(value, { fetcher = globalThis.fetch, ...options } = {}) {
  const name = railStationName(value);
  if (!name) return null;
  const local = SG_LANDMARKS.find(entry => entry.railStation && railStationName(entry.label) === name);
  if (local) return { label: local.label, latitude: local.lat, longitude: local.lon, precision: 'point' };
  if (typeof fetcher !== 'function') return null;
  const stationOptions = { ...options, fetcher, railStation: true };
  const initial = await queryNominatim(`${name} MRT station`, stationOptions);
  // OSM index names sometimes omit the transit suffix, while the result still
  // needs to match the rail feature type and station name exactly.
  const hit = initial.hit ?? (initial.ok ? (await queryNominatim(name, stationOptions)).hit : null);
  return hit ? {
    label: value, latitude: Number(hit.lat), longitude: Number(hit.lon), precision: 'point',
  } : null;
}

function buildAreaRecord(area, report = null) {
  if (!area) return null;
  return {
    id: area.id ?? null,
    label: area.label,
    matchedAddress: area.matchedAddress ?? `${area.label}, Singapore`,
    lat: area.lat,
    lon: area.lon,
    granularity: 'area',
    report,
  };
}

function areaFromNominatimHit(hit, fallbackArea, report) {
  if (fallbackArea) return buildAreaRecord(fallbackArea, report);
  const addr = hit?.address ?? {};
  const name = addr.suburb || addr.neighbourhood || addr.city_district || addr.town || addr.quarter;
  if (name) {
    const matchedLocal = matchPlanningArea(name);
    if (matchedLocal) return buildAreaRecord(matchedLocal, report);
    return {
      id: null,
      label: name,
      matchedAddress: `${name}, Singapore`,
      lat: Number(hit.lat),
      lon: Number(hit.lon),
      granularity: 'area',
      report,
    };
  }
  return null;
}

/**
 * Deterministic key representing all map-relevant fields of an incident.
 * Returns null when no location, area, or caller location is recorded yet.
 */
export function incidentMapKey(incident) {
  const fields = getIncidentFields(incident);
  const location = extractFieldReport(fields.location);
  const area = extractFieldReport(fields.area ?? fields.initialArea);
  const unit = extractFieldReport(fields.unit);
  const caller = extractFieldReport(fields.callerLocation);
  const locationNeedsReview = Boolean(incident?.locationNeedsReview);

  if (!location && !area && !unit && !caller && !locationNeedsReview) {
    return null;
  }

  const canonical = JSON.stringify({
    l: location ? [location.text, location.status, location.uncertain] : null,
    a: area ? area.text : null,
    u: unit ? unit.text : null,
    c: caller ? caller.text : null,
    r: locationNeedsReview,
  });

  return crypto.createHash('sha256').update(canonical).digest('hex').slice(0, 16);
}

/**
 * Resolve an incident's Singapore map state:
 * - Curated local SG HDB/landmark/planning-area directory first (<1 ms, deterministic)
 * - Singapore-scoped OpenStreetMap Nominatim fallback for arbitrary spoken addresses
 * - Strict refusal of ambiguous/uncertain locations (incident: null, needsReview: true)
 * - Strict separation of caller whereabouts from incident location
 * - Verified nearby SPF NPCs (within 3 km, or at least 3 nearest) only when incident is pinned
 */
export async function resolveIncidentMap(
  incident,
  { fetcher = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS, minIntervalMs, bypassCache = false } = {},
) {
  const fields = getIncidentFields(incident);
  const key = incidentMapKey(incident);
  const rawLocationReport = extractFieldReport(fields.location);
  const explicitAreaReport = extractFieldReport(fields.area ?? fields.initialArea);
  const unitReport = extractFieldReport(fields.unit);
  const callerReport = extractFieldReport(fields.callerLocation);
  const flaggedNeedsReview = Boolean(incident?.locationNeedsReview || rawLocationReport?.uncertain);

  // Resilient promotion: if location is absent or only a broad planning area, and unitOrLandmark
  // holds a specific Singapore block/street/landmark (e.g. "Block 183 Toa Payoh Central, Lift Lobby B"),
  // promote it cleanly so the incident pins reliably without losing the sub-unit detail.
  let locationReport = rawLocationReport;
  let effectiveUnitText = unitReport?.text ?? null;
  let promotedFromAreaLocation = null;
  if (!flaggedNeedsReview && unitReport) {
    const locationMissingOrAreaOnly =
      !rawLocationReport || isPurePlanningAreaText(rawLocationReport.text);
    if (locationMissingOrAreaOnly) {
      const promoted = extractPromotableAddressFromUnit(unitReport.text);
      if (promoted) {
        if (rawLocationReport && isPurePlanningAreaText(rawLocationReport.text)) {
          promotedFromAreaLocation = rawLocationReport;
        }
        locationReport = {
          ...unitReport,
          text: promoted.address,
        };
        effectiveUnitText = promoted.unit;
      }
    }
  }

  // Keep caller whereabouts strictly separate from the incident location.
  // Never copy callerLocation into incident or area, and omit caller note only when identical to incident location.
  let caller = null;
  if (callerReport) {
    const sameAsIncident =
      Boolean(locationReport) &&
      normalizeText(callerReport.text) === normalizeText(locationReport.text);
    if (!sameAsIncident) {
      caller = {
        text: callerReport.text,
        report: callerReport,
        separateFromIncident: true,
      };
    }
  }

  const reported = locationReport
    ? {
        ...locationReport,
        unit: effectiveUnitText,
      }
    : null;

  const base = {
    key,
    area: null,
    currentArea: null,
    incident: null,
    reported,
    caller,
    needsReview: false,
    status: 'awaiting_location',
    lookupSource: 'none',
    lookupUnavailable: false,
    stations: [],
    stationDataset: SPF_STATION_DATASET,
  };

  // Resolve any explicitly provided initial planning area (strictly from incident area, never callerLocation).
  const areaSourceReport = explicitAreaReport ?? promotedFromAreaLocation;
  const explicitAreaMatch =
    areaSourceReport && !isUncertainLocationText(areaSourceReport.text)
      ? matchPlanningArea(areaSourceReport.text)
      : null;
  if (explicitAreaMatch) {
    base.area = buildAreaRecord(explicitAreaMatch, areaSourceReport);
    base.currentArea = base.area;
    base.lookupSource = 'local';
    base.status = 'initial_area';
  }

  // No incident location reported yet (even if third-party caller whereabouts is known).
  if (!locationReport) {
    if (flaggedNeedsReview) {
      base.needsReview = true;
      base.status = 'needs_clarification';
    }
    return base;
  }

  // Strictly refuse ambiguous or uncertain locations — leave incident pin null with zero guessed pin.
  if (flaggedNeedsReview || isUncertainLocationText(locationReport.text)) {
    return {
      ...base,
      incident: null,
      needsReview: true,
      status: 'needs_clarification',
      stations: [],
    };
  }

  // 1. Check curated Singapore HDB/landmark directory for instant deterministic exact match.
  const landmark = matchCuratedLandmark(locationReport.text);
  if (landmark) {
    const areaRecord =
      base.area ?? buildAreaRecord(PLANNING_AREA_BY_ID.get(landmark.areaId), locationReport);
    const pinned = {
      id: landmark.id,
      label: landmark.label,
      matchedAddress: landmark.matchedAddress,
      lat: landmark.lat,
      lon: landmark.lon,
      unit: effectiveUnitText,
      granularity: 'exact',
      lookupSource: 'local',
      report: locationReport,
    };
    return {
      ...base,
      area: areaRecord,
      currentArea: areaRecord,
      incident: pinned,
      needsReview: false,
      status: 'clarified',
      lookupSource: 'local',
      lookupUnavailable: false,
      stations: nearbyStations(pinned),
    };
  }

  // 2. Check if the reported text is a Singapore planning area (e.g. "Toa Payoh", "Bugis", "Tiong Bahru").
  // Area-only locations populate `area` (Initial area view) without placing a false clarified pin.
  const planningArea = matchPlanningArea(locationReport.text);
  if (planningArea && isPureAreaPhrase(locationReport.text, planningArea)) {
    const areaRecord = buildAreaRecord(planningArea, locationReport);
    return {
      ...base,
      area: areaRecord,
      currentArea: areaRecord,
      incident: null,
      needsReview: false,
      status: 'initial_area',
      lookupSource: 'local',
      lookupUnavailable: false,
      stations: [],
    };
  }

  // 3. Fall back to Singapore-scoped OpenStreetMap Nominatim for arbitrary spoken addresses.
  if (!looksSpecificEnoughForNominatim(locationReport.text) || typeof fetcher !== 'function') {
    return {
      ...base,
      area: base.area ?? (planningArea ? buildAreaRecord(planningArea, locationReport) : null),
      currentArea: base.currentArea ?? (planningArea ? buildAreaRecord(planningArea, locationReport) : null),
      incident: null,
      needsReview: true,
      status: 'needs_clarification',
      stations: [],
    };
  }

  const nominatim = await queryNominatim(locationReport.text, {
    fetcher,
    timeoutMs,
    minIntervalMs,
    bypassCache,
  });

  if (nominatim.unavailable) {
    const fallbackArea = base.area ?? (planningArea ? buildAreaRecord(planningArea, locationReport) : null);
    return {
      ...base,
      area: fallbackArea,
      currentArea: fallbackArea,
      incident: null,
      needsReview: true,
      status: 'lookup_unavailable',
      lookupSource: 'nominatim',
      lookupUnavailable: true,
      stations: [],
    };
  }

  if (!nominatim.hit) {
    const fallbackArea = base.area ?? (planningArea ? buildAreaRecord(planningArea, locationReport) : null);
    return {
      ...base,
      area: fallbackArea,
      currentArea: fallbackArea,
      incident: null,
      needsReview: true,
      status: 'needs_clarification',
      lookupSource: 'nominatim',
      lookupUnavailable: false,
      stations: [],
    };
  }

  const lat = Number(nominatim.hit.lat);
  const lon = Number(nominatim.hit.lon);
  const matchedAddress =
    typeof nominatim.hit.display_name === 'string' && nominatim.hit.display_name.trim()
      ? nominatim.hit.display_name.trim()
      : locationReport.text;
  const derivedArea = base.area ?? areaFromNominatimHit(nominatim.hit, planningArea, locationReport);

  const pinned = {
    id: null,
    label: locationReport.text,
    matchedAddress,
    lat,
    lon,
    unit: effectiveUnitText,
    granularity: 'exact',
    lookupSource: 'nominatim',
    report: locationReport,
  };

  return {
    ...base,
    area: derivedArea,
    currentArea: derivedArea,
    incident: pinned,
    needsReview: false,
    status: 'clarified',
    lookupSource: 'nominatim',
    lookupUnavailable: false,
    stations: nearbyStations(pinned),
  };
}

/**
 * Verify that `stationId` is an eligible nearby verified SPF NPC for the incident's
 * current clarified location. Used by dispatch approval guards.
 */
export async function resolveEligibleStation(incident, stationId, options = {}) {
  const map = await resolveIncidentMap(incident, options);
  if (!map.incident || map.needsReview) {
    return { ok: false, reason: 'location_unclarified', station: null, map };
  }
  if (typeof stationId !== 'string' || !stationId.trim()) {
    return { ok: false, reason: 'station_required', station: null, map };
  }
  const station = map.stations.find((entry) => entry.id === stationId.trim()) ?? null;
  if (!station) {
    return { ok: false, reason: 'station_not_eligible', station: null, map };
  }
  return { ok: true, reason: null, station, map };
}
