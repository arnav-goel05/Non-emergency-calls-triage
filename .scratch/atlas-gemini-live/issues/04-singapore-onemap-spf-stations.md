# 04: Singapore OneMap, Geocoding & Verified SPF Station Pins

**What to build:** Replace the US map layer with official OneMap Singapore raster tiles, a verified Singapore Police Force Neighbourhood Police Centre (NPC) dataset, a curated local Singapore HDB/landmark lookup backed by Singapore-scoped Nominatim fallback, Initial area vs. Clarified precision toggling, and clear separation between incident location and caller location.

**Blocked by:** 01 · Core Atlas Shell, Zero-Friction Sessions & Instant SSE Sync

**Status:** ready-for-agent

- [ ] The Operator **Incident location** map renders real OneMap Singapore raster tiles (`GreyLite` / `Default`) centered on Singapore with interactive pan/zoom, keyboard controls, and Singapore Land Authority OneMap attribution, requiring zero extra API keys.
- [ ] Reported locations resolve first against a curated Singapore HDB/landmark/area directory (covering demo locations and major Singapore planning areas instantaneously) and fall back to Singapore-scoped OpenStreetMap Nominatim for arbitrary spoken addresses; ambiguous or unresolvable locations remain unpinned with explicit uncertainty status.
- [ ] The map supports **Initial area** vs. **Clarified** precision toggling, displays caller whereabouts separately whenever the caller is at a different location than the incident, and never centers the incident pin on a third-party witness's address.
- [ ] When an incident location is clarified and pinned, nearby real verified **SPF Neighbourhood Police Centres (NPCs)** (at least the 3 nearest, or all within 3 km) appear on the map with accurate names, addresses, distances, and clickable details.
- [ ] Session diagnostics record geocoding inputs, lookup source (local vs. Nominatim), uncertainty flags, and returned eligible SPF stations.
- [ ] Automated server-boundary tests (with a stubbed Nominatim responder) verify local Singapore resolution, Nominatim fallback, ambiguous-address refusal, witness-vs-incident separation, and eligible SPF NPC selection.
