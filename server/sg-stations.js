// Verified Singapore Police Force (SPF) Neighbourhood Police Centres (NPCs)
// Coordinates grounded in OneMap Singapore / SLA WGS84 data and official SPF directory.

const SPF_NPC_DIRECTORY_URL =
  'https://www.police.gov.sg/Contact-Us/Police-Establishments/Neighbourhood-Police-Centres';

const EARTH_RADIUS_KM = 6371;

export const SINGAPORE_BOUNDS = Object.freeze({
  minLat: 1.14,
  maxLat: 1.49,
  minLon: 103.56,
  maxLon: 104.08,
});

export const SPF_STATION_DATASET = Object.freeze({
  name: 'Singapore Police Force Neighbourhood Police Centres',
  agency: 'Singapore Police Force',
  source: SPF_NPC_DIRECTORY_URL,
  coverage:
    'Singapore (15 verified SPF Neighbourhood Police Centres across Central, Tanglin, Ang Mo Kio, Bedok, Clementi, and Jurong Divisions)',
  count: 15,
});

export const SPF_STATIONS = Object.freeze(
  [
    {
      id: 'toa-payoh-npc',
      name: 'Toa Payoh NPC',
      division: 'Tanglin Division',
      address: '93 Toa Payoh Central, Toa Payoh Community Building, #01-02, Singapore 319194',
      lat: 1.332303,
      lon: 103.847953,
      coverage: 'Toa Payoh Central, Lorongs 1–8, HDB Hub',
      source: SPF_NPC_DIRECTORY_URL,
    },
    {
      id: 'bishan-npc',
      name: 'Bishan NPC',
      division: 'Tanglin Division',
      address: '20 Bishan Street 23, Singapore 579757',
      lat: 1.357802,
      lon: 103.847715,
      coverage: 'Bishan, Junction 8, Marymount',
      source: SPF_NPC_DIRECTORY_URL,
    },
    {
      id: 'amk-south-npc',
      name: 'Ang Mo Kio South NPC',
      division: 'Ang Mo Kio Division',
      address: '81 Ang Mo Kio Avenue 3, Singapore 569929',
      lat: 1.369912,
      lon: 103.851676,
      coverage: 'Ang Mo Kio Central, AMK Hub, Ave 1–6',
      source: SPF_NPC_DIRECTORY_URL,
    },
    {
      id: 'amk-north-npc',
      name: 'Ang Mo Kio North NPC (Div HQ)',
      division: 'Ang Mo Kio Division',
      address: '51 Ang Mo Kio Avenue 9, Singapore 569784',
      lat: 1.384919,
      lon: 103.845047,
      coverage: 'AMK North, Yio Chu Kang',
      source: SPF_NPC_DIRECTORY_URL,
    },
    {
      id: 'serangoon-npc',
      name: 'Serangoon NPC',
      division: 'Ang Mo Kio Division',
      address: '50 Serangoon Avenue 2, #01-01 / #01-02, Singapore 556129',
      lat: 1.3535,
      lon: 103.868,
      coverage: 'Serangoon Central, NEX, Braddell Heights',
      source: SPF_NPC_DIRECTORY_URL,
    },
    {
      id: 'rochor-npc',
      name: 'Rochor NPC',
      division: 'Central Division',
      address: '11 Kampong Kapor Road, Singapore 208678',
      lat: 1.30766,
      lon: 103.85427,
      coverage: 'Bugis, Rochor, Victoria St, Little India',
      source: SPF_NPC_DIRECTORY_URL,
    },
    {
      id: 'kampong-java-npc',
      name: 'Kampong Java NPC (Tanglin HQ)',
      division: 'Tanglin Division',
      address: '21 Kampong Java Road, Singapore 228892',
      lat: 1.31204,
      lon: 103.84648,
      coverage: 'Novena, Newton, Bukit Timah / Kampong Java',
      source: SPF_NPC_DIRECTORY_URL,
    },
    {
      id: 'orchard-npc',
      name: 'Orchard NPC',
      division: 'Tanglin Division',
      address: '51 Killiney Road, Singapore 239572',
      lat: 1.29899,
      lon: 103.83979,
      coverage: 'Orchard Rd, Somerset, ION, River Valley',
      source: SPF_NPC_DIRECTORY_URL,
    },
    {
      id: 'marina-bay-npc',
      name: 'Marina Bay NPC',
      division: 'Central Division',
      address: '70 Marina View, Singapore 018962',
      lat: 1.27481,
      lon: 103.84901,
      coverage: 'Marina Bay, Raffles Place, CBD',
      source: SPF_NPC_DIRECTORY_URL,
    },
    {
      id: 'bukit-merah-east-npc',
      name: 'Bukit Merah East NPC (Central HQ)',
      division: 'Central Division',
      address: '391 New Bridge Road, Police Cantonment Complex Blk A, Singapore 088762',
      lat: 1.27841,
      lon: 103.83933,
      coverage: 'Outram, Chinatown, Cantonment, Tiong Bahru East',
      source: SPF_NPC_DIRECTORY_URL,
    },
    {
      id: 'bukit-merah-west-npc',
      name: 'Bukit Merah West NPC',
      division: 'Clementi Division',
      address: '500 Bukit Merah View, #01-01, Singapore 159682',
      lat: 1.2842,
      lon: 103.8217,
      coverage: 'Tiong Bahru, Redhill, Bukit Merah',
      source: SPF_NPC_DIRECTORY_URL,
    },
    {
      id: 'tampines-npc',
      name: 'Tampines NPC',
      division: 'Bedok Division',
      address: '6 Tampines Avenue 4, Singapore 529682',
      lat: 1.34626,
      lon: 103.93871,
      coverage: 'Tampines Central, Our Tampines Hub',
      source: SPF_NPC_DIRECTORY_URL,
    },
    {
      id: 'bedok-npc',
      name: 'Bedok NPC (Bedok HQ)',
      division: 'Bedok Division',
      address: '30 Bedok North Road, Singapore 469676',
      lat: 1.33271,
      lon: 103.93706,
      coverage: 'Bedok Town Centre, Bedok Mall, Bedok North',
      source: SPF_NPC_DIRECTORY_URL,
    },
    {
      id: 'clementi-npc',
      name: 'Clementi NPC (Clementi HQ)',
      division: 'Clementi Division',
      address: '6 Lempeng Drive, Singapore 128496',
      lat: 1.32193,
      lon: 103.76011,
      coverage: 'Clementi Central, West Coast',
      source: SPF_NPC_DIRECTORY_URL,
    },
    {
      id: 'jurong-east-npc',
      name: 'Jurong East NPC',
      division: 'Jurong Division',
      address: '92 Boon Lay Way, Singapore 609962',
      lat: 1.34013,
      lon: 103.73723,
      coverage: 'Jurong East, JEM/Westgate, Chinese Garden',
      source: SPF_NPC_DIRECTORY_URL,
    },
  ].map((station) => Object.freeze(station)),
);

const STATIONS_BY_ID = new Map(SPF_STATIONS.map((station) => [station.id, station]));

function toRadians(degrees) {
  return (degrees * Math.PI) / 180;
}

function readCoords(point) {
  if (!point || typeof point !== 'object') return null;
  const lat = Number(point.lat);
  const lon = Number(point.lon ?? point.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return { lat, lon };
}

export function isWithinSingapore(point) {
  const coords = readCoords(point);
  if (!coords) return false;
  return (
    coords.lat >= SINGAPORE_BOUNDS.minLat &&
    coords.lat <= SINGAPORE_BOUNDS.maxLat &&
    coords.lon >= SINGAPORE_BOUNDS.minLon &&
    coords.lon <= SINGAPORE_BOUNDS.maxLon
  );
}

/**
 * Great-circle straight-line distance in kilometres using the Haversine formula.
 */
export function distanceKm(a, b) {
  const from = readCoords(a);
  const to = readCoords(b);
  if (!from || !to) return Number.NaN;

  const dLat = toRadians(to.lat - from.lat);
  const dLon = toRadians(to.lon - from.lon);
  const lat1 = toRadians(from.lat);
  const lat2 = toRadians(to.lat);

  const sinHalfLat = Math.sin(dLat / 2);
  const sinHalfLon = Math.sin(dLon / 2);
  const h =
    sinHalfLat * sinHalfLat +
    Math.cos(lat1) * Math.cos(lat2) * sinHalfLon * sinHalfLon;

  return 2 * EARTH_RADIUS_KM * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
}

export function getStationById(stationId) {
  if (typeof stationId !== 'string' || !stationId.trim()) return null;
  return STATIONS_BY_ID.get(stationId.trim()) ?? null;
}

/**
 * Return all verified SPF NPCs within `radiusKm` (default 3 km), or at least
 * `minCount` (default 3) nearest verified SPF NPCs, sorted by straight-line distance.
 * Points outside Singapore return an empty list.
 */
export function nearbyStations(point, { radiusKm = 3, minCount = 3 } = {}) {
  const coords = readCoords(point);
  if (!coords || !isWithinSingapore(coords)) return [];

  const ranked = SPF_STATIONS.map((station) => ({
    ...station,
    distanceKm: Number(distanceKm(coords, station).toFixed(2)),
  })).sort((left, right) => left.distanceKm - right.distanceKm || left.id.localeCompare(right.id));

  const withinRadius = ranked.filter((station) => station.distanceKm <= radiusKm);
  if (withinRadius.length >= minCount) return withinRadius;
  return ranked.slice(0, Math.min(minCount, ranked.length));
}
