// Operator Incident Location Map — OneMap Singapore raster tiles + verified SPF NPC markers.

const TILE_SERVICE = 'https://www.onemap.gov.sg/maps/tiles/GreyLite/';
const SINGAPORE_CENTER = { lat: 1.3521, lon: 103.8198 };
const SINGAPORE_BOUNDS = {
  minLat: 1.14,
  maxLat: 1.49,
  minLon: 103.56,
  maxLon: 104.08,
};
const MINIMUM_ZOOM = 11;
const MAXIMUM_ZOOM = 19;
const DEFAULT_ZOOM = 12;
const AREA_ZOOM = 14;
const CLARIFIED_ZOOM = 16;
const TILE_SIZE = 256;

const byId = (id) => document.getElementById('map-' + id);

const icons = {
  incident:
    '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.5"/></svg>',
  station:
    '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M12 21c-5-3-8-7-8-12V5l8-3 8 3v4c0 5-3 9-8 12Z"/><path d="M12 7v7m-3-3.5h6"/></svg>',
};

function project({ lat, lon }, zoom) {
  const scale = TILE_SIZE * 2 ** zoom;
  return {
    x: ((lon + 180) / 360) * scale,
    y: ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * scale,
  };
}

function unproject({ x, y }, zoom) {
  const scale = TILE_SIZE * 2 ** zoom;
  return {
    lon: (x / scale) * 360 - 180,
    lat: (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / scale))) * 180) / Math.PI,
  };
}

function clampToSingapore({ lat, lon }) {
  return {
    lat: Math.max(SINGAPORE_BOUNDS.minLat, Math.min(SINGAPORE_BOUNDS.maxLat, lat)),
    lon: Math.max(SINGAPORE_BOUNDS.minLon, Math.min(SINGAPORE_BOUNDS.maxLon, lon)),
  };
}

function positioned(target, x, y) {
  target.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
}

function sourceLabel(report) {
  const who =
    { 'operator-confirmed': 'Confirmed by operator', 'caller-confirmed': 'Confirmed by caller' }[report?.status] ??
    'Reported by caller';
  const time = report?.source?.createdAt;
  const when =
    time > 0
      ? new Date(time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
      : '';
  return [who, when].filter(Boolean).join(' · ');
}

export function createIncidentMap({ lookup } = {}) {
  const canvas = byId('canvas');
  const tiles = byId('tiles');
  const markers = byId('markers');
  const initial = byId('initial');
  const clarified = byId('clarified');
  const zoomIn = byId('zoom-in');
  const zoomOut = byId('zoom-out');
  const tooltip = byId('tooltip');
  const placeholderBadge = byId('placeholder-badge');
  const panel = canvas.parentElement;
  const attribution = panel.querySelector('.map-attribution');
  const mapOverlays = Array.from(
    panel.querySelectorAll('.map-heading, .map-precision, .map-zoom, .map-status, .map-attribution'),
  );

  // Activate live OneMap tile canvas immediately.
  canvas.classList.remove('map-placeholder');
  if (placeholderBadge) placeholderBadge.hidden = true;

  let osmCredit = byId('osm-credit');
  if (!osmCredit && attribution) {
    osmCredit = document.createElement('a');
    osmCredit.id = 'map-osm-credit';
    osmCredit.href = 'https://www.openstreetmap.org/copyright';
    osmCredit.target = '_blank';
    osmCredit.rel = 'noopener noreferrer';
    osmCredit.textContent = '© OpenStreetMap contributors';
    osmCredit.hidden = true;
    attribution.append(osmCredit);
  }

  const visibleTiles = new Map();
  const markerElements = new Map();
  let center = SINGAPORE_CENTER;
  let zoom = DEFAULT_ZOOM;
  let result;
  let mode = 'initial';
  let selected;
  let mapState;
  let busy = false;
  let failed = false;
  let tilesFailed = false;
  let pan;
  let onStationAction;
  let stationActionState;
  let tooltipTrigger;
  let stationToRefocus;
  let scheduled = false;
  let fitOnResize = true;

  const activePoint = () => (mode === 'clarified' ? result?.incident : result?.area ?? result?.currentArea);

  function showStatus() {
    const point = activePoint();
    let caption =
      point?.label ??
      (mode === 'clarified' ? result?.incident?.matchedAddress : 'Singapore · approximate');
    if (mode === 'initial' && point) caption += ' · approximate';
    byId('caption').textContent = caption ?? 'Singapore · approximate';

    const status = [];
    if (busy) status.push('Checking location…');
    else if (failed || result?.lookupUnavailable) status.push('Location lookup unavailable.');
    else if (result?.needsReview) status.push('Location needs clarification.');
    else if (result?.reported && !result.incident && !result.area) status.push('Address or locality needed.');
    if (tilesFailed) status.push('Map imagery unavailable.');
    if (result?.caller?.text) status.push('Caller whereabouts: ' + result.caller.text + '.');
    if (mode === 'clarified' && result?.incident && !result.stations?.length) {
      const coverage = result.stationDataset?.coverage ?? 'Singapore';
      status.push('No verified SPF stations nearby. Coverage: ' + coverage + '.');
    }

    byId('status').textContent = status.join(' ');

    const stationCredit = byId('station-credit');
    if (stationCredit) {
      stationCredit.hidden = mode !== 'clarified' || !result?.stations?.length;
      if (result?.stationDataset?.coverage) {
        stationCredit.title = 'Verified coverage: ' + result.stationDataset.coverage;
      }
    }
    if (osmCredit) {
      osmCredit.hidden = result?.lookupSource !== 'nominatim';
    }

    byId('retry').hidden = !mapState || busy || !(failed || result?.lookupUnavailable);
    initial.setAttribute('aria-pressed', String(mode === 'initial'));
    clarified.setAttribute('aria-pressed', String(mode === 'clarified'));
    clarified.disabled = !result?.incident;
  }

  function showTooltip(item, trigger) {
    selected = item;
    const nextTrigger = item ? trigger : null;
    if (tooltipTrigger !== nextTrigger) {
      tooltipTrigger?.setAttribute('aria-expanded', 'false');
      nextTrigger?.setAttribute('aria-expanded', 'true');
      tooltipTrigger = nextTrigger;
    }
    tooltip.hidden = !item;
    if (!item) return;

    const { report, matchedAddress, unit, lookupSource, station } = item;
    if (station) {
      byId('source').textContent = [
        station.division || 'Singapore Police Force',
        station.distanceKm.toFixed(1) + ' km straight line',
      ]
        .filter(Boolean)
        .join(' · ');
      byId('label').textContent = station.name;
      byId('detail').textContent = station.address;
    } else {
      byId('source').textContent = sourceLabel(report);
      const primaryLabel = [report?.text ?? item.label, unit].filter(Boolean).join(' · ');
      byId('label').textContent = primaryLabel || item.label || 'Clarified incident location';
      const sourceNote =
        lookupSource === 'nominatim'
          ? 'OpenStreetMap Singapore lookup.'
          : lookupSource === 'local'
            ? 'Verified Singapore directory.'
            : '';
      const detailParts = [
        matchedAddress && matchedAddress !== primaryLabel ? matchedAddress : '',
        sourceNote,
        report?.evidence && report.evidence !== report.text ? '“' + report.evidence + '”' : '',
      ].filter(Boolean);
      byId('detail').textContent = detailParts.join(' ');
    }

    const sourceLink = byId('source-link');
    sourceLink.hidden = !station || !station.source;
    if (station?.source) {
      sourceLink.href = station.source;
      sourceLink.textContent = 'SPF directory';
    }

    const stationAction = byId('station-action');
    stationAction.hidden = !station || !onStationAction;
    stationAction.disabled = Boolean(stationActionState?.disabled);
    stationAction.textContent = stationActionState?.label || 'Send simulated dispatch';
    scheduleDraw();
  }

  function closeTooltip() {
    const trigger = tooltipTrigger;
    showTooltip(null);
    const focusTarget = trigger?.isConnected && !trigger.hidden ? trigger : canvas;
    focusTarget.focus({ preventScroll: true });
  }

  function positionTooltip() {
    if (tooltip.hidden) return;
    tooltip.style.translate = '';
    const { left, top, width, height } = tooltip.getBoundingClientRect();
    const bounds = canvas.getBoundingClientRect();
    const inset = 7;
    const incidentPin = markers.querySelector('.incident:not([hidden])');
    const incidentBounds = incidentPin?.getBoundingClientRect();
    const pinBounds = incidentBounds ? [incidentBounds] : [];
    if (tooltipTrigger && tooltipTrigger !== incidentPin && !tooltipTrigger.hidden) {
      pinBounds.push(tooltipTrigger.getBoundingClientRect());
    }
    const blocked = (x, y, obstacles, gap) =>
      obstacles.some(
        (entry) =>
          x < entry.right + gap &&
          x + width > entry.left - gap &&
          y < entry.bottom + gap &&
          y + height > entry.top - gap,
      );
    if (!blocked(left, top, pinBounds, inset)) return;

    const overlays = mapOverlays
      .map((element) => element.getBoundingClientRect())
      .filter((entry) => entry.width && entry.height);

    function placeAround(obstacles, gap) {
      const xs = [
        left,
        bounds.right - width - inset,
        ...obstacles.flatMap((entry) => [entry.left - width - gap, entry.right + gap]),
      ];
      const ys = [
        top,
        bounds.top + inset,
        ...obstacles.flatMap((entry) => [entry.top - height - gap, entry.bottom + gap]),
      ];
      return xs
        .flatMap((x) => ys.map((y) => ({ x, y })))
        .filter(
          ({ x, y }) =>
            x >= bounds.left + inset &&
            x + width <= bounds.right - inset &&
            y >= bounds.top + inset &&
            y + height <= bounds.bottom - inset &&
            !blocked(x, y, obstacles, gap),
        )
        .sort((a, b) => Math.hypot(a.x - left, a.y - top) - Math.hypot(b.x - left, b.y - top))[0];
    }

    const obstacles = [...pinBounds, ...overlays];
    const position =
      placeAround(obstacles, inset) ??
      placeAround(obstacles, 2) ??
      (incidentBounds && placeAround([incidentBounds, ...overlays], 2));
    if (position) tooltip.style.translate = `${position.x - left}px ${position.y - top}px`;
  }

  function setZoom(next) {
    zoom = Math.max(MINIMUM_ZOOM, Math.min(MAXIMUM_ZOOM, next));
    zoomIn.disabled = zoom === MAXIMUM_ZOOM;
    zoomOut.disabled = zoom === MINIMUM_ZOOM;
  }

  function fit() {
    const point = activePoint();
    center = point ? clampToSingapore(point) : SINGAPORE_CENTER;
    const defaultZoom = canvas.clientWidth && canvas.clientWidth < 400 ? MINIMUM_ZOOM : DEFAULT_ZOOM;
    setZoom(mode === 'clarified' && point ? CLARIFIED_ZOOM : point ? AREA_ZOOM : defaultZoom);
    fitOnResize = !canvas.clientWidth || !canvas.clientHeight;
    if (mode !== 'clarified' || fitOnResize || !point || !result?.stations?.length) return;

    // Fit incident pin and nearby SPF NPC markers into the viewport cleanly.
    const points = [point, ...result.stations];
    const positions = points.map((entry) => project(entry, 0));
    const minX = Math.min(...positions.map((entry) => entry.x));
    const maxX = Math.max(...positions.map((entry) => entry.x));
    const minY = Math.min(...positions.map((entry) => entry.y));
    const maxY = Math.max(...positions.map((entry) => entry.y));
    const spanX = maxX - minX;
    const spanY = maxY - minY;
    const factor = Math.max(
      spanX / Math.max(canvas.clientWidth - 106, 100),
      spanY / Math.max(canvas.clientHeight - 135, 100),
    );
    if (factor > 0) {
      setZoom(Math.min(CLARIFIED_ZOOM, Math.floor(Math.log2(1 / factor))));
    }
    center = clampToSingapore(unproject({ x: (minX + maxX) / 2, y: (minY + maxY) / 2 }, 0));
  }

  function drawTiles(topLeft, width, height) {
    const wanted = new Set();
    const extent = 2 ** zoom;
    let hasFailedTile = false;

    for (
      let row = Math.floor(topLeft.y / TILE_SIZE);
      row <= Math.floor((topLeft.y + height - 1) / TILE_SIZE);
      row += 1
    ) {
      if (row < 0 || row >= extent) continue;
      for (
        let col = Math.floor(topLeft.x / TILE_SIZE);
        col <= Math.floor((topLeft.x + width - 1) / TILE_SIZE);
        col += 1
      ) {
        const tileCol = ((col % extent) + extent) % extent;
        const key = `${zoom}/${tileCol}/${row}`;
        wanted.add(key);
        let tile = visibleTiles.get(key);
        if (!tile) {
          tile = document.createElement('img');
          tile.alt = '';
          tile.draggable = false;
          tile.addEventListener(
            'error',
            () => {
              if (visibleTiles.get(key) !== tile) return;
              tile.hidden = true;
              scheduleDraw();
            },
            { once: true },
          );
          // OneMap Singapore uses standard XYZ tile coordinates: /{z}/{x}/{y}.png
          tile.src = `${TILE_SERVICE}${zoom}/${tileCol}/${row}.png`;
          visibleTiles.set(key, tile);
          tiles.append(tile);
        }
        hasFailedTile ||= tile.hidden;
        positioned(tile, col * TILE_SIZE - topLeft.x, row * TILE_SIZE - topLeft.y);
      }
    }

    for (const [key, tile] of visibleTiles) {
      if (wanted.has(key)) continue;
      visibleTiles.delete(key);
      tile.remove();
    }

    if (tilesFailed !== hasFailedTile) {
      tilesFailed = hasFailedTile;
      showStatus();
    }
  }

  function setMarkers() {
    markerElements.clear();
    markers.replaceChildren();
    const point = activePoint();
    if (!point) return;

    if (mode === 'initial') {
      const area = document.createElement('div');
      area.className = 'map-area';
      area.setAttribute('aria-hidden', 'true');
      markers.append(area);
      markerElements.set(area, point);
      return;
    }

    const positions = [point, ...(result?.stations ?? [])];
    for (const [index, position] of positions.entries()) {
      const station = index ? position : null;
      const item = station ? { station } : point;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'map-marker ' + (station ? 'station' : 'incident');
      button.dataset.markerKind = station ? 'station' : 'incident';
      if (station) button.dataset.stationId = station.id;
      button.setAttribute(
        'aria-label',
        station
          ? `${station.name}, ${station.division}, ${station.distanceKm.toFixed(1)} kilometers`
          : 'Clarified incident location',
      );
      button.setAttribute('aria-controls', tooltip.id);
      button.setAttribute('aria-expanded', 'false');
      button.innerHTML = station ? icons.station : icons.incident;
      if (station) {
        const label = document.createElement('span');
        label.textContent = station.name;
        button.append(label);
      }
      button.addEventListener('click', (event) => {
        if (tooltipTrigger === button) {
          showTooltip(null);
          return;
        }
        showTooltip(item, button);
        if (event.detail === 0) {
          positionTooltip();
          tooltip.focus();
        }
      });
      markers.append(button);
      markerElements.set(button, position);
    }
  }

  function draw() {
    scheduled = false;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return;
    if (fitOnResize) fit();

    const middle = project(center, zoom);
    const topLeft = { x: Math.round(middle.x - width / 2), y: Math.round(middle.y - height / 2) };
    drawTiles(topLeft, width, height);

    const stationPositions = Array.from(markerElements).filter(([marker]) => marker.classList.contains('station'));
    for (const [marker, location] of markerElements) {
      const point = project(location, zoom);
      const x = point.x - topLeft.x;
      const y = point.y - topLeft.y;
      if (marker.classList.contains('station')) {
        const neighbor = stationPositions.find(([node, entry]) => {
          if (node === marker) return false;
          const other = project(entry, zoom);
          return Math.abs(other.x - point.x) < 72 && Math.abs(other.y - point.y) < 34;
        });
        marker.dataset.labelSide = neighbor ? (project(neighbor[1], zoom).x > point.x ? 'left' : 'right') : '';
      }
      marker.hidden = x < 0 || x > width || y < 0 || y > height;
      positioned(marker, x, y);
    }

    positionTooltip();

    if (result && stationToRefocus) {
      const match = stationPositions.find(([marker, station]) => !marker.hidden && station.id === stationToRefocus);
      stationToRefocus = undefined;
      if (document.activeElement === canvas) match?.[0].focus({ preventScroll: true });
    }
  }

  function scheduleDraw() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(draw);
  }

  function showMode(next, openSource = false) {
    mode = next === 'clarified' && result?.incident ? 'clarified' : 'initial';
    fit();
    setMarkers();
    showStatus();
    showTooltip(openSource && mode === 'clarified' ? result.incident : null, markers.firstElementChild);
    scheduleDraw();
  }

  function applyResolved(resolved) {
    result = resolved;
    showMode(result?.incident ? 'clarified' : 'initial', Boolean(result?.incident));
  }

  async function load(request) {
    if (typeof lookup !== 'function') return;
    busy = true;
    failed = false;
    showStatus();
    try {
      const resolved = await lookup(request.credentials);
      if (mapState !== request) return;
      if (resolved.key && resolved.key !== request.key) {
        mapState = { ...request, missed: true };
        return;
      }
      applyResolved(resolved);
    } catch {
      if (mapState !== request) return;
      failed = true;
    } finally {
      if (mapState === request || mapState?.missed) {
        busy = false;
        showStatus();
      }
    }
  }

  function update(snapshot, credentials) {
    const key = snapshot?.incidentMapKey ?? snapshot?.map?.key ?? null;
    if (!key && !mapState) return;
    if (mapState?.key === key && mapState?.credentials === credentials) return;

    const active = document.activeElement;
    const inTooltip = tooltip.contains(active);
    if (inTooltip || markerElements.has(active)) {
      const trigger = inTooltip ? tooltipTrigger : active;
      stationToRefocus = markerElements.get(trigger)?.id;
      canvas.focus({ preventScroll: true });
    }

    if (!key || mapState?.credentials !== credentials) stationToRefocus = undefined;
    mapState = key ? { credentials, key } : undefined;
    result = undefined;
    busy = false;
    failed = false;
    showMode('initial');

    if (mapState) {
      if (typeof lookup === 'function') {
        void load(mapState);
      } else if (snapshot?.map && snapshot.map.key === key) {
        applyResolved(snapshot.map);
      }
    }
  }

  function move(dx, dy) {
    const point = project(center, zoom);
    const bounds = TILE_SIZE * 2 ** zoom;
    const next = unproject(
      {
        x: (((point.x + dx) % bounds) + bounds) % bounds,
        y: Math.max(0, Math.min(bounds, point.y + dy)),
      },
      zoom,
    );
    center = clampToSingapore(next);
    scheduleDraw();
  }

  function changeZoom(direction) {
    setZoom(zoom + direction);
    scheduleDraw();
  }

  canvas.addEventListener('pointerdown', (event) => {
    if (event.target.closest('button') || event.button !== 0) return;
    stationToRefocus = undefined;
    pan = { id: event.pointerId, x: event.clientX, y: event.clientY };
    canvas.setPointerCapture(pan.id);
  });

  canvas.addEventListener('pointermove', (event) => {
    if (pan?.id !== event.pointerId) return;
    move(pan.x - event.clientX, pan.y - event.clientY);
    pan.x = event.clientX;
    pan.y = event.clientY;
  });

  canvas.addEventListener('lostpointercapture', () => {
    pan = undefined;
  });

  canvas.addEventListener('blur', () => {
    stationToRefocus = undefined;
  });

  canvas.addEventListener('keydown', (event) => {
    if (event.target !== canvas) return;
    const offset = {
      ArrowLeft: [-48, 0],
      ArrowRight: [48, 0],
      ArrowUp: [0, -48],
      ArrowDown: [0, 48],
    }[event.key];
    if (offset) move(...offset);
    else if (event.key === '+' || event.key === '=') changeZoom(1);
    else if (event.key === '-') changeZoom(-1);
    else return;
    stationToRefocus = undefined;
    event.preventDefault();
  });

  const resize = new ResizeObserver(scheduleDraw);
  resize.observe(canvas);
  resize.observe(tooltip.parentElement);

  initial.addEventListener('click', () => showMode('initial'));
  clarified.addEventListener('click', () => showMode('clarified', true));
  zoomIn.addEventListener('click', () => changeZoom(1));
  zoomOut.addEventListener('click', () => changeZoom(-1));
  byId('retry').addEventListener('click', () => {
    if (mapState) void load(mapState);
  });
  byId('tooltip-close').addEventListener('click', closeTooltip);

  panel.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || tooltip.hidden) return;
    if (event.target !== tooltipTrigger && !tooltip.contains(event.target)) return;
    event.preventDefault();
    closeTooltip();
  });

  byId('station-action').addEventListener('click', () => {
    if (selected?.station && onStationAction) onStationAction(selected.station);
  });

  // Initial Singapore render.
  setZoom(DEFAULT_ZOOM);
  showStatus();
  scheduleDraw();

  return {
    update,
    setResult(resolved) {
      applyResolved(resolved);
    },
    setStationAction(action, state) {
      if (
        onStationAction === action &&
        stationActionState?.disabled === state?.disabled &&
        stationActionState?.label === state?.label
      ) {
        return;
      }
      onStationAction = action;
      stationActionState = state;
      showTooltip(selected, tooltipTrigger);
    },
    getState() {
      return { mode, zoom, center, result };
    },
  };
}
