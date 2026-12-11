import { resolveIncidentMap, resolveSingaporeRailStation } from './sg-geocoder.js';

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
      Promise.resolve().then(() => resolve(fact.value, kind)).then(result => {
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
