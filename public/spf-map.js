const TILE_SIZE = 256;
const SINGAPORE = { latitude: 1.3521, longitude: 103.8198 };
const MIN_ZOOM = 11;
const MAX_ZOOM = 17;
const DEFAULT_ZOOM = 12;

function mapPoint(zoom, { latitude, longitude } = SINGAPORE) {
  const world = TILE_SIZE * 2 ** zoom;
  const radians = latitude * Math.PI / 180;
  return {
    x: world * (longitude + 180) / 360,
    y: world * (1 - Math.asinh(Math.tan(radians)) / Math.PI) / 2,
  };
}

export function createSpfMap(loadBasemap, showEvidence) {
  const tiles = document.getElementById('spf-map-tiles');
  const status = document.getElementById('spf-map-status');
  const cartoCredit = document.getElementById('spf-map-carto-credit');
  const oneMapCredit = document.getElementById('spf-map-onemap-credit');
  let configurationRequest;
  let key;
  let zoom = DEFAULT_ZOOM;
  let center = mapPoint(zoom);
  let frame;
  let drag;
  let animation;
  let displayed;
  let pending;
  let locations = new Map();
  let focusedLocation;
  const markers = document.createElement('div');
  markers.className = 'spf-map-markers';
  tiles.append(markers);

  function drawMarkers(width, height) {
    for (const { node, location } of locations.values()) {
      const point = mapPoint(zoom, location);
      const x = point.x - center.x + width / 2;
      const y = point.y - center.y + height / 2;
      node.hidden = x < 0 || x > width || y < 0 || y > height;
      node.style.transform = `translate(${x}px, ${y}px) translateX(-50%)`;
      node.classList.toggle('is-focused', location.id === focusedLocation);
    }
  }

  function setLocations(next, { initialFocus } = {}) {
    const previous = locations;
    locations = new Map(next.map(location => {
      const existing = previous.get(location.id);
      const interactive = Boolean(showEvidence && location.evidence?.length);
      const tag = interactive ? 'button' : 'span';
      const node = existing?.node.localName === tag ? existing.node : document.createElement(tag);
      if (existing && node !== existing.node) existing.node.remove();
      if (interactive) {
        node.type = 'button';
        node.onclick = () => {
          focusLocation(location.id);
          showEvidence(location.evidence);
        };
      }
      node.className = 'spf-map-marker';
      node.dataset.precision = location.precision;
      node.dataset.locationId = location.id;
      node.textContent = location.precision === 'area' ? `${location.label} (approximate)` : location.label;
      return [location.id, { node, location }];
    }));
    for (const [id, { node }] of previous) {
      if (!locations.has(id)) node.remove();
    }
    for (const { node } of locations.values()) {
      if (!node.isConnected) markers.append(node);
    }
    const before = previous.get(focusedLocation)?.location;
    const after = locations.get(focusedLocation)?.location;
    if (!after) {
      focusedLocation = undefined;
      if (initialFocus) focusLocation(initialFocus);
    } else if (before?.latitude !== after.latitude || before?.longitude !== after.longitude ||
        before?.precision !== after.precision) {
      focusLocation(focusedLocation);
    }
    scheduleDraw();
  }

  function focusLocation(id) {
    const entry = locations.get(id);
    if (!entry) return;
    focusedLocation = id;
    zoom = entry.location.precision === 'area' ? 14 : 16;
    const { x, y } = mapPoint(zoom, entry.location);
    moveCamera(x, y);
  }

  function createTile(level, x, y) {
    const tile = document.createElement('img');
    tile.alt = '';
    tile.draggable = false;
    tile.addEventListener('load', scheduleDraw, { once: true });
    tile.addEventListener('error', () => {
      tile.hidden = true;
      scheduleDraw();
    }, { once: true });
    if (key) {
      // The browser-facing key can be restricted to the dashboard's origin.
      tile.referrerPolicy = 'origin';
      tile.src = `https://basemaps.cartocdn.com/rastertiles/voyager/${level}/${x}/${y}.png?key=${encodeURIComponent(key)}`;
    } else {
      tile.src = `https://www.onemap.gov.sg/maps/tiles/GreyLite/${level}/${x}/${y}.png`;
    }
    return tile;
  }

  function createLayer(level) {
    const element = document.createElement('div');
    element.className = 'spf-map-layer';
    element.hidden = true;
    tiles.append(element);
    return { level, element, origin: mapPoint(level), images: new Map() };
  }

  function renderLayer(layer, width, height) {
    const { level, element, origin, images } = layer;
    const scale = 2 ** (zoom - level);
    const left = center.x / scale - width / (2 * scale);
    const top = center.y / scale - height / (2 * scale);
    element.style.transform = `translate(${(origin.x - left) * scale}px, ${(origin.y - top) * scale}px) scale(${scale})`;

    // As the user zooms out quickly, keep the visible detail tiles as a bridge
    // without downloading a large area at their old zoom level.
    if (scale < 0.5) return;
    const maxTile = 2 ** level - 1;
    const firstColumn = Math.max(0, Math.floor(left / TILE_SIZE));
    const firstRow = Math.max(0, Math.floor(top / TILE_SIZE));
    const lastColumn = Math.min(maxTile, Math.ceil((left + width / scale) / TILE_SIZE) - 1);
    const lastRow = Math.min(maxTile, Math.ceil((top + height / scale) / TILE_SIZE) - 1);
    const range = `${firstColumn}:${firstRow}:${lastColumn}:${lastRow}`;
    if (layer.range === range) return;
    layer.range = range;
    const active = new Set();

    for (let x = firstColumn; x <= lastColumn; x++) {
      for (let y = firstRow; y <= lastRow; y++) {
        const id = `${x}/${y}`;
        active.add(id);
        if (images.has(id)) continue;
        const tile = createTile(level, x, y);
        tile.style.transform = `translate(${x * TILE_SIZE - origin.x}px, ${y * TILE_SIZE - origin.y}px)`;
        images.set(id, tile);
        element.append(tile);
      }
    }
    for (const [id, tile] of images) {
      if (active.has(id)) continue;
      tile.remove();
      images.delete(id);
    }
  }

  function draw() {
    const { clientWidth: width, clientHeight: height } = tiles;
    if (!width || !height) return;
    drawMarkers(width, height);
    if (key === undefined) return;
    const level = Math.round(zoom);
    if (!displayed) {
      displayed = createLayer(level);
      displayed.element.hidden = false;
    }
    renderLayer(displayed, width, height);

    if (pending && pending.level !== level) {
      pending.element.remove();
      pending = undefined;
    }
    if (level !== displayed.level) {
      pending ??= createLayer(level);
      renderLayer(pending, width, height);
      const replacement = [...pending.images.values()];
      if (replacement.length && replacement.every(tile => tile.complete && tile.naturalWidth > 0)) {
        displayed.element.remove();
        displayed = pending;
        displayed.element.hidden = false;
        pending = undefined;
      }
    }

    const images = [...displayed.images.values()];
    status.hidden = images.some(tile => tile.complete && tile.naturalWidth > 0);
    const message = images.some(tile => !tile.complete) ? 'Loading basemap…' : 'Basemap unavailable.';
    if (!status.hidden && status.textContent !== message) status.textContent = message;
  }

  function scheduleDraw() {
    if (frame !== undefined || !tiles.clientWidth || !tiles.clientHeight) return;
    frame = requestAnimationFrame(now => {
      frame = undefined;
      if (animation) {
        const { from, target, startedAt, offsetX, offsetY } = animation;
        const progress = Math.min(1, (now - startedAt) / 220);
        if (progress >= 1) animation = undefined;
        applyZoom(from + (target - from) * (1 - (1 - progress) ** 3), offsetX, offsetY);
      }
      draw();
      if (animation) scheduleDraw();
    });
  }

  function updateCenter(x, y) {
    const edge = TILE_SIZE * 2 ** zoom - 1;
    center = { x: Math.max(0, Math.min(edge, x)), y: Math.max(0, Math.min(edge, y)) };
  }

  function moveCamera(x, y) {
    animation = undefined;
    updateCenter(x, y);
    scheduleDraw();
  }

  function applyZoom(next, offsetX, offsetY) {
    const scale = 2 ** (next - zoom);
    zoom = next;
    updateCenter((center.x + offsetX) * scale - offsetX, (center.y + offsetY) * scale - offsetY);
  }

  function zoomBy(delta, offsetX = 0, offsetY = 0) {
    const goal = animation?.target ?? zoom;
    const target = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, goal + delta));
    if (target === goal) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      animation = undefined;
      applyZoom(target, offsetX, offsetY);
    } else {
      animation = { from: zoom, target, startedAt: performance.now(), offsetX, offsetY };
    }
    scheduleDraw();
  }

  tiles.addEventListener('wheel', event => {
    if (key === undefined || !event.deltaY) return;
    event.preventDefault();
    const units = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? tiles.clientHeight : 1;
    const delta = Math.max(-0.8, Math.min(0.8, -event.deltaY * units / 240));
    const bounds = tiles.getBoundingClientRect();
    zoomBy(delta, event.clientX - bounds.left - bounds.width / 2,
      event.clientY - bounds.top - bounds.height / 2);
  }, { passive: false });

  tiles.addEventListener('pointerdown', event => {
    if (key === undefined || event.button !== 0 || drag || event.target.closest('button')) return;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
    tiles.setPointerCapture(event.pointerId);
    tiles.classList.add('dragging');
  });
  tiles.addEventListener('pointermove', event => {
    if (drag?.id !== event.pointerId) return;
    moveCamera(center.x + drag.x - event.clientX, center.y + drag.y - event.clientY);
    drag.x = event.clientX;
    drag.y = event.clientY;
  });
  tiles.addEventListener('lostpointercapture', event => {
    if (drag?.id !== event.pointerId) return;
    drag = undefined;
    tiles.classList.remove('dragging');
  });

  const arrowSteps = { ArrowLeft: [-96, 0], ArrowRight: [96, 0], ArrowUp: [0, -96], ArrowDown: [0, 96] };
  tiles.addEventListener('keydown', event => {
    if (key === undefined) return;
    const step = arrowSteps[event.key];
    if (step) moveCamera(center.x + step[0], center.y + step[1]);
    else if (event.key === '+' || event.key === '=') zoomBy(1);
    else if (event.key === '-') zoomBy(-1);
    else return;
    event.preventDefault();
  });

  new ResizeObserver(draw).observe(tiles);

  return {
    setLocations, focusLocation,
    reset() {
      setLocations([]);
      zoom = DEFAULT_ZOOM;
      const { x, y } = mapPoint(zoom);
      moveCamera(x, y);
    },
    show() {
      if (configurationRequest) return;
      configurationRequest = loadBasemap().then(config => {
        key = config.key;
        cartoCredit.hidden = !key;
        oneMapCredit.hidden = Boolean(key);
        if (!key) oneMapCredit.querySelector('img').src = 'https://www.onemap.gov.sg/web-assets/images/logo/om_logo.png';
        draw();
      }).catch(() => {
        configurationRequest = undefined;
        status.textContent = 'Basemap unavailable.';
      });
    },
  };
}
