const FACT_LABELS = {
  incident: 'Caller account',
  category: 'Category',
  location: 'Location',
  area: 'Initial area',
  unit: 'Unit or landmark',
  callerLocation: 'Caller location',
  suspectOnScene: 'Suspect on scene',
  weapon: 'Weapon',
  scamBank: 'Bank / platform',
  scamTransferTiming: 'Transfer timing',
  scamAmount: 'Amount',
  additionalDetail: 'Details',
};

const THREAT_STATUS_LABELS = {
  active: 'Threat ongoing',
  ended: 'Threat ended',
  denied: 'Threat denied by caller',
  unknown: 'Unknown',
};

const INJURY_STATUS_LABELS = {
  reported: 'Injuries reported',
  none: 'No injuries reported',
  unknown: 'Unknown',
};

const PROPOSED_ACTION_LABELS = {
  'urgent-dispatch': 'Urgent SPF dispatch (pending operator)',
  'priority-patrol': 'Priority SPF patrol (pending operator)',
  'routine-guidance': 'Routine SPF guidance — no dispatch (pending operator)',
};

function normalizeCompare(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function defaultHasTurn(turnId) {
  if (!turnId) return false;
  return Boolean(
    document.querySelector(`[data-turn-id="${CSS.escape(String(turnId))}"]`) ||
      document.getElementById('turn-' + turnId),
  );
}

function createUncertaintyBadge(text = 'Needs clarification') {
  const badge = document.createElement('span');
  badge.className = 'fact-badge fact-badge-uncertain';
  badge.textContent = text;
  badge.style.display = 'inline-block';
  badge.style.marginInlineStart = '6px';
  badge.style.padding = '1px 7px';
  badge.style.borderRadius = '999px';
  badge.style.fontSize = '11px';
  badge.style.fontWeight = '650';
  badge.style.verticalAlign = 'middle';
  badge.style.background = '#fff3d1';
  badge.style.color = '#6b4d12';
  badge.style.border = '1px solid #f0da9a';
  return badge;
}

function createMetaNote(text) {
  const note = document.createElement('span');
  note.className = 'fact-meta-note';
  note.textContent = text;
  note.style.display = 'block';
  note.style.marginTop = '2px';
  note.style.fontSize = '12px';
  note.style.color = '#526079';
  return note;
}

export function createIncidentReportCard({
  focusSourceTurn = () => {},
  hasTurn = defaultHasTurn,
  onFactVisible = () => {},
  manageTabs = true,
} = {}) {
  const threatList = document.getElementById('threat-facts');
  const injuriesList = document.getElementById('injuries-facts');
  const tabList = document.getElementById('report-tabs');
  const tabs = tabList ? [...tabList.querySelectorAll('button[role="tab"]')] : [];
  const renderedCache = new WeakMap();
  let lastIncident = null;

  function selectTab(active) {
    if (!active || !tabs.length) return;
    for (const tab of tabs) {
      const selected = tab === active;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      const panelId = tab.getAttribute('aria-controls');
      const panel = panelId ? document.getElementById(panelId) : null;
      if (panel) panel.inert = !selected;
    }
    if (lastIncident) update(lastIncident);
  }

  if (manageTabs && tabs.length) {
    for (const tab of tabs) {
      tab.addEventListener('click', () => selectTab(tab));
      tab.addEventListener('keydown', (event) => {
        const next = {
          Home: tabs[0],
          End: tabs[tabs.length - 1],
          ArrowLeft: tabs.find((item) => item !== tab),
          ArrowRight: tabs.find((item) => item !== tab),
        }[event.key];
        if (!next) return;
        event.preventDefault();
        selectTab(next);
        next.focus();
      });
    }
  }

  function renderSheet(list, rows, criticalKeys = []) {
    if (!list) return;
    const panel = list.closest('[role="tabpanel"]');
    const visible = !panel?.inert;

    const prepared = rows.filter(Boolean).map((row) => ({
      ...row,
      linked: Boolean(row.turnId && hasTurn(row.turnId)),
    }));

    if (visible) {
      for (const row of prepared) {
        if (row.turnId) onFactVisible(row.key, row.turnId);
      }
    }

    const marker = JSON.stringify([prepared, criticalKeys]);
    if (renderedCache.get(list) === marker) return;
    renderedCache.set(list, marker);

    list.replaceChildren(
      ...prepared.map(({ key, label, value, turnId, linked, quote, uncertain, uncertainLabel, note }) => {
        const name = document.createElement('dt');
        name.textContent = label;

        const detail = document.createElement('dd');
        detail.dataset.factKey = key;

        if (linked) {
          const source = document.createElement('button');
          source.type = 'button';
          source.className = 'report-source';
          source.dataset.sourceTurn = turnId;
          source.textContent = value;
          source.title = quote ? `Source: “${quote}”` : 'Show in transcript';
          source.setAttribute('aria-label', `${value}. Show in transcript`);
          source.addEventListener('click', () => focusSourceTurn(turnId));
          detail.append(source);
        } else {
          const text = document.createElement('span');
          text.textContent = value;
          detail.append(text);
        }

        if (uncertain) {
          detail.append(createUncertaintyBadge(uncertainLabel || 'Needs clarification'));
        }
        if (note) {
          detail.append(createMetaNote(note));
        }

        if (['threat', 'injuries'].includes(key)) {
          detail.classList.add('report-headline');
        }
        if (criticalKeys.includes(key)) {
          detail.classList.add('critical');
        }

        const rowEl = document.createElement('div');
        rowEl.dataset.factRow = key;
        rowEl.append(name, detail);
        return rowEl;
      }),
    );
  }

  function buildFact(fields, key, label = FACT_LABELS[key] ?? key, fallback = null) {
    const field = fields[key];
    if (!field && !fallback) return null;
    const value = field?.value ?? fallback;
    if (!value) return null;
    return {
      key,
      label,
      value,
      turnId: field?.source?.messageId ?? null,
      quote: field?.source?.quote ?? field?.evidence ?? null,
      uncertain: Boolean(field?.uncertain || field?.needsClarification || field?.status === 'needs-clarification'),
    };
  }

  function buildSharedLocationRows(incident, fields) {
    const rows = [];
    const locationChanges = Array.isArray(incident?.changes)
      ? incident.changes.filter((entry) => entry?.field === 'location')
      : [];
    const latestLocationChange = locationChanges.at(-1);

    const locationRow = buildFact(fields, 'location');
    if (locationRow) {
      if (incident?.locationNeedsReview) {
        locationRow.uncertain = true;
      }
      if (latestLocationChange?.from) {
        locationRow.note = `Updated from ${latestLocationChange.from}`;
      }
      rows.push(locationRow);
    } else if (fields.area) {
      const areaRow = buildFact(fields, 'area');
      if (areaRow) {
        if (incident?.locationNeedsReview) {
          areaRow.uncertain = true;
        }
        rows.push(areaRow);
      }
    } else if (incident?.locationNeedsReview) {
      rows.push({
        key: 'location',
        label: FACT_LABELS.location,
        value: 'Unconfirmed',
        turnId: null,
        uncertain: true,
        uncertainLabel: 'Needs clarification',
      });
    }

    const unitRow = buildFact(fields, 'unit');
    if (unitRow) rows.push(unitRow);

    const callerLocField = fields.callerLocation;
    if (callerLocField?.value) {
      const sameAsIncident =
        Boolean(fields.location?.value) &&
        normalizeCompare(callerLocField.value) === normalizeCompare(fields.location.value);
      if (!sameAsIncident) {
        rows.push(buildFact(fields, 'callerLocation'));
      }
    }

    return rows;
  }

  function update(incident) {
    lastIncident = incident ?? null;
    const fields = incident?.fields ?? {};
    const sharedLocation = buildSharedLocationRows(incident, fields);

    const threatKind = fields.threat?.kind ?? 'unknown';
    const threatStatus = THREAT_STATUS_LABELS[threatKind] ?? 'Unknown';
    const threatRow = buildFact(fields, 'threat', 'Status', threatStatus);
    if (threatRow && threatRow.value === fields.incident?.value) {
      threatRow.value = threatStatus;
    }

    const threatDetailText = fields.threat?.evidence;
    const showThreatDetail =
      Boolean(threatDetailText) &&
      normalizeCompare(threatDetailText) !== normalizeCompare(threatRow?.value) &&
      normalizeCompare(threatDetailText) !== normalizeCompare(fields.incident?.value);

    const threatDetailRow = showThreatDetail
      ? {
          key: 'threatDetail',
          label: 'Threat detail',
          value: threatDetailText,
          turnId: fields.threat?.source?.messageId ?? null,
          quote: fields.threat?.source?.quote ?? null,
        }
      : null;

    const proposed = incident?.proposedAction;
    const proposedRow = proposed?.type
      ? {
          key: 'proposedAction',
          label: 'Suggested action',
          value: PROPOSED_ACTION_LABELS[proposed.type] ?? proposed.summary ?? proposed.type,
          turnId: proposed.source?.messageId ?? null,
          quote: proposed.reason ?? null,
          note: proposed.summary && PROPOSED_ACTION_LABELS[proposed.type] ? proposed.summary : null,
        }
      : null;

    const criticalThreatKeys = [
      (incident?.review === 'immediate-threat' || threatKind === 'active') && 'threat',
    ].filter(Boolean);

    const threatRows = [
      threatRow,
      ...sharedLocation,
      buildFact(fields, 'incident'),
      threatDetailRow,
      buildFact(fields, 'suspectOnScene'),
      buildFact(fields, 'weapon'),
      buildFact(fields, 'scamBank'),
      buildFact(fields, 'scamTransferTiming'),
      buildFact(fields, 'scamAmount'),
      buildFact(fields, 'additionalDetail'),
      proposedRow,
    ];
    renderSheet(threatList, threatRows, criticalThreatKeys);

    const injuryKind = fields.injuries?.kind ?? 'unknown';
    const injuryStatus = INJURY_STATUS_LABELS[injuryKind] ?? 'Unknown';
    const injuryBase = buildFact(fields, 'injuries', 'Status', injuryStatus);
    const injuryRow = injuryBase ? { ...injuryBase, value: injuryStatus } : null;

    const injuryEvidence = fields.injuries?.evidence;
    const showInjuryAccount =
      Boolean(injuryEvidence) &&
      normalizeCompare(injuryEvidence) !== normalizeCompare(injuryStatus);
    const injuryAccountRow = showInjuryAccount
      ? {
          key: 'injuryAccount',
          label: 'Caller account',
          value: injuryEvidence,
          turnId: fields.injuries?.source?.messageId ?? null,
          quote: fields.injuries?.source?.quote ?? null,
        }
      : null;

    const criticalInjuryKeys = [injuryKind === 'reported' && 'injuries'].filter(Boolean);
    renderSheet(injuriesList, [injuryRow, ...sharedLocation, injuryAccountRow], criticalInjuryKeys);
  }

  function reset() {
    lastIncident = null;
    if (threatList) renderedCache.delete(threatList);
    if (injuriesList) renderedCache.delete(injuriesList);
    if (tabs[0]) selectTab(tabs[0]);
    update(null);
  }

  return {
    update,
    reset,
    selectTab,
  };
}

export const createIncidentCard = createIncidentReportCard;
