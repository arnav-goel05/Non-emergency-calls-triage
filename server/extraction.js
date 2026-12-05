// Deterministic structured fact extraction, validation, and state projection
// for Atlas on Gemini 4 Live (Singapore Police Force intake demo).

import {
  extractPromotableAddressFromUnit,
  isPurePlanningAreaText,
  isUncertainLocationText,
} from './sg-geocoder.js';

export const VALID_INCIDENT_CATEGORIES = Object.freeze([
  'active-threat',
  'property-crime',
  'disturbance',
  'scam-fraud',
  'suspicious-activity',
  'other-police',
]);

export const INCIDENT_CATEGORY_LABELS = Object.freeze({
  'active-threat': 'Active threat',
  'property-crime': 'Break-in / property crime',
  disturbance: 'Disturbance',
  'scam-fraud': 'Suspected scam / fraud',
  'suspicious-activity': 'Suspicious activity',
  'other-police': 'Police matter',
});

export const VALID_THREAT_STATES = Object.freeze(['active', 'ended', 'denied', 'unknown']);

export const THREAT_STATE_LABELS = Object.freeze({
  active: 'Threat ongoing',
  ended: 'Threat ended',
  denied: 'Threat denied by caller',
  unknown: 'Unknown',
});

export const VALID_INJURY_STATES = Object.freeze(['reported', 'none', 'unknown']);

export const INJURY_STATE_LABELS = Object.freeze({
  reported: 'Injuries reported',
  none: 'No injuries reported',
  unknown: 'Unknown',
});

export const VALID_SUSPECT_ON_SCENE = Object.freeze(['yes', 'no', 'unknown']);

export const SUSPECT_ON_SCENE_LABELS = Object.freeze({
  yes: 'Suspect on scene',
  no: 'Suspect left scene',
  unknown: 'Unknown',
});

export const VALID_PERSON_SUBJECTS = Object.freeze(['other', 'caller']);

export const VALID_CLOTHING_SLOTS = Object.freeze([
  'headwear',
  'outerwear',
  'top',
  'bottom',
  'footwear',
]);

export const VALID_FEELINGS = Object.freeze(['calm', 'unsure', 'worried', 'overwhelmed']);

const FEELING_SYNONYMS = Object.freeze({
  calm: 'calm',
  relieved: 'calm',
  okay: 'calm',
  ok: 'calm',
  fine: 'calm',
  steady: 'calm',
  composed: 'calm',
  unsure: 'unsure',
  uncertain: 'unsure',
  confused: 'unsure',
  lost: 'unsure',
  hesitant: 'unsure',
  worried: 'worried',
  scared: 'worried',
  afraid: 'worried',
  frightened: 'worried',
  anxious: 'worried',
  nervous: 'worried',
  shaken: 'worried',
  uneasy: 'worried',
  concerned: 'worried',
  upset: 'worried',
  overwhelmed: 'overwhelmed',
  panicked: 'overwhelmed',
  panicking: 'overwhelmed',
  terrified: 'overwhelmed',
  hysterical: 'overwhelmed',
  frozen: 'overwhelmed',
  desperate: 'overwhelmed',
});

export const VALID_POLICE_ACTIONS = Object.freeze([
  'urgent-dispatch',
  'priority-patrol',
  'routine-guidance',
]);

export const POLICE_ACTION_LABELS = Object.freeze({
  'urgent-dispatch': 'Urgent SPF dispatch',
  'priority-patrol': 'Priority SPF patrol',
  'routine-guidance': 'Routine SPF guidance (no dispatch)',
});

export const OUTFIT_COLORS = Object.freeze({
  beige: '#c7ac83',
  black: '#34353b',
  blue: '#4776ad',
  brown: '#795848',
  burgundy: '#774250',
  charcoal: '#50565e',
  dark: '#2c3e50',
  gray: '#79828c',
  grey: '#79828c',
  green: '#527b59',
  khaki: '#a0926e',
  light: '#d8dee4',
  maroon: '#793942',
  navy: '#375475',
  olive: '#778358',
  orange: '#ba6b3f',
  pink: '#bf7d97',
  purple: '#876397',
  red: '#9e4148',
  tan: '#b99663',
  teal: '#407e83',
  white: '#ffffff',
  yellow: '#b7963f',
});

const COLOR_ALIASES = Object.freeze({
  dark: 'dark',
  'dark denim': 'dark',
  'dark-denim': 'dark',
  'dark jeans': 'dark',
  'dark blue': 'navy',
  'dark-blue': 'navy',
  'navy blue': 'navy',
  charcoal: 'charcoal',
  'charcoal grey': 'charcoal',
  'charcoal gray': 'charcoal',
  'dark grey': 'charcoal',
  'dark gray': 'charcoal',
  light: 'light',
  'light grey': 'grey',
  'light gray': 'grey',
  silver: 'grey',
  cream: 'beige',
  'off white': 'beige',
  'off-white': 'beige',
  crimson: 'red',
  scarlet: 'red',
  'dark red': 'maroon',
  wine: 'burgundy',
  'light brown': 'tan',
  'dark brown': 'brown',
  'dark green': 'olive',
  'army green': 'olive',
  turquoise: 'teal',
  cyan: 'teal',
  violet: 'purple',
  lavender: 'purple',
  gold: 'yellow',
  mustard: 'yellow',
  denim: 'blue',
  'light denim': 'blue',
  'light-denim': 'blue',
  'light blue': 'blue',
  'sky blue': 'blue',
});

const SAFE_LABEL_RE = /^[A-Za-z0-9][A-Za-z0-9\s\-/'.,&()]{0,63}$/;
const SAFE_COLOR_LABEL_RE = /^[a-z][a-z\s-]{0,30}[a-z]$/;

export const EXTRACTION_TOOL_DECLARATIONS = Object.freeze([
  {
    name: 'update_incident_facts',
    description:
      'Record or update structured Singapore Police Force (SPF) incident facts explicitly stated by the caller. Keep incidentLocation strictly separate from callerLocation when a third-party witness is calling from elsewhere. Mark locationUncertain true whenever the caller is unsure about the exact block or address.',
    parameters: {
      type: 'OBJECT',
      properties: {
        summary: {
          type: 'STRING',
          description: 'Concise plain-language summary of what is happening.',
        },
        incidentCategory: {
          type: 'STRING',
          enum: [...VALID_INCIDENT_CATEGORIES],
          description: 'Broad SPF police incident category.',
        },
        incidentLocation: {
          type: 'STRING',
          description:
            'Specific Singapore incident address — MUST contain any block number, street/road name, postal code, or named building (e.g. "Block 412 Bedok North Ave 2", "100 Beach Road", "Junction 8"). Always put block/street addresses here, NEVER in unitOrLandmark. Do not copy a third-party caller location here.',
        },
        initialArea: {
          type: 'STRING',
          description:
            'Approximate Singapore neighbourhood or planning area when only a rough area is known (e.g. Bishan, Bedok, Orchard).',
        },
        unitOrLandmark: {
          type: 'STRING',
          description:
            'Strictly for sub-building unit/floor/lobby details ONLY (e.g. "#05-120", "Lift Lobby A", "Void Deck", "Level 3"). Do NOT put block numbers or street addresses here — put those in incidentLocation.',
        },
        locationUncertain: {
          type: 'BOOLEAN',
          description: 'Set true if the caller indicates uncertainty about the exact incident location.',
        },
        callerLocation: {
          type: 'STRING',
          description: 'Where the caller is currently located, especially if different from the incident location.',
        },
        ongoingThreat: {
          type: 'STRING',
          enum: [...VALID_THREAT_STATES],
          description: 'Whether an active physical threat is ongoing right now.',
        },
        threatDetail: {
          type: 'STRING',
          description: 'Short factual detail about the threat or safety situation.',
        },
        injuries: {
          type: 'STRING',
          enum: [...VALID_INJURY_STATES],
          description: 'Whether any injuries are reported.',
        },
        injuryDetail: {
          type: 'STRING',
          description: 'Short detail about reported injuries or confirmation of no injuries.',
        },
        suspectOnScene: {
          type: 'STRING',
          enum: [...VALID_SUSPECT_ON_SCENE],
          description: 'Whether the suspect or intruder is still on scene.',
        },
        weaponMentioned: {
          type: 'STRING',
          description: 'Any weapon or dangerous object mentioned, or None reported.',
        },
        scamBank: {
          type: 'STRING',
          description: 'For suspected scam or fraud cases, the bank or payment platform involved (e.g. DBS, OCBC, PayNow).',
        },
        scamTransferTiming: {
          type: 'STRING',
          description: 'For suspected scam or fraud cases, when the transfer occurred or whether funds were sent.',
        },
        scamAmount: {
          type: 'STRING',
          description: 'For suspected scam or fraud cases, the amount transferred or requested (e.g. S$4,800).',
        },
        additionalDetail: {
          type: 'STRING',
          description: 'Other concise police-relevant detail (direction of travel, safe place, vehicle, etc.).',
        },
        evidenceQuote: {
          type: 'STRING',
          description: 'Short verbatim phrase from the caller supporting this update.',
        },
      },
    },
  },
  {
    name: 'record_person_description',
    description:
      'Record clothing items described by the caller for either the other person (suspect/subject) or the caller themselves. Pass ALL clothing items mentioned for that person in ONE single call using the items array rather than making separate calls per garment.',
    parameters: {
      type: 'OBJECT',
      properties: {
        subject: {
          type: 'STRING',
          enum: [...VALID_PERSON_SUBJECTS],
          description: 'Whether the clothing belongs to the other person (suspect/subject) or the caller.',
        },
        items: {
          type: 'ARRAY',
          description:
            'All clothing items described for this person in one single array (e.g. headwear, outerwear, top, bottom, footwear).',
          items: {
            type: 'OBJECT',
            properties: {
              slot: {
                type: 'STRING',
                enum: [...VALID_CLOTHING_SLOTS],
                description: 'Garment slot on the person figure.',
              },
              garment: {
                type: 'STRING',
                description: 'Short garment name (e.g. hoodie, jacket, t-shirt, jeans, shorts, cap, sneakers).',
              },
              color: {
                type: 'STRING',
                description:
                  'Primary garment color word (e.g. red, black, blue, navy, white, grey, green, yellow, beige, brown, orange, pink, purple, maroon, khaki).',
              },
              detail: {
                type: 'STRING',
                description: 'Optional brief distinguishing detail (e.g. carrying black backpack, striped).',
              },
            },
            required: ['slot', 'garment'],
          },
        },
        evidenceQuote: {
          type: 'STRING',
          description: 'Short verbatim phrase from the caller describing the clothing.',
        },
      },
      required: ['subject', 'items'],
    },
  },
  {
    name: 'record_caller_feeling',
    description:
      'Record how the caller explicitly states they are feeling in their own words. Call ONLY when the caller explicitly names or describes their emotional state — never infer feelings from voice tone alone.',
    parameters: {
      type: 'OBJECT',
      properties: {
        feeling: {
          type: 'STRING',
          enum: [...VALID_FEELINGS],
          description: 'Normalized feeling bucket matching what the caller explicitly stated.',
        },
        rawFeeling: {
          type: 'STRING',
          description: 'The exact feeling word the caller used (e.g. scared, panicking, confused, calm).',
        },
        quote: {
          type: 'STRING',
          description: 'Short verbatim quote from the caller stating how they feel.',
        },
      },
      required: ['feeling', 'quote'],
    },
  },
  {
    name: 'propose_police_action',
    description:
      'Propose a Singapore Police Force (SPF) intake action for the human operator to review and approve. This NEVER dispatches units or notifies police on its own — only the human operator can approve.',
    parameters: {
      type: 'OBJECT',
      properties: {
        type: {
          type: 'STRING',
          enum: [...VALID_POLICE_ACTIONS],
          description:
            'SPF police recommendation: urgent-dispatch for immediate physical danger, priority-patrol for active/recent property crime or witness report, routine-guidance for non-emergency police matters such as suspected scams with no physical danger.',
        },
        summary: {
          type: 'STRING',
          description: 'Short recommendation headline for the human operator.',
        },
        reason: {
          type: 'STRING',
          description: 'Brief factual basis from the caller report.',
        },
        guidanceSteps: {
          type: 'ARRAY',
          items: { type: 'STRING' },
          description: 'Optional SPF routine next steps when recommending routine-guidance.',
        },
      },
      required: ['type', 'summary', 'reason'],
    },
  },
]);

export const EXTRACTION_TOOLS = Object.freeze([
  {
    functionDeclarations: EXTRACTION_TOOL_DECLARATIONS,
  },
]);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function sanitizeText(value, maxLen = 240) {
  if (typeof value !== 'string') return null;
  const cleaned = value
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return null;
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen).trim() : cleaned;
}

function normalizeComparable(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function normalizeColor(rawColor) {
  if (rawColor === undefined || rawColor === null || rawColor === '') {
    return { ok: true, color: null, colorHex: null };
  }
  if (typeof rawColor !== 'string') {
    return { ok: false, error: 'Clothing color must be a string.' };
  }
  const cleaned = sanitizeText(rawColor, 32)?.toLowerCase();
  if (!cleaned) {
    return { ok: true, color: null, colorHex: null };
  }
  if (/[;:<>{}()[\]"'`\\]|url\b|expression\b/i.test(cleaned)) {
    return { ok: false, error: 'Clothing color contains disallowed characters.' };
  }
  const aliased = COLOR_ALIASES[cleaned] ?? cleaned;
  if (OUTFIT_COLORS[aliased]) {
    return { ok: true, color: aliased, colorHex: OUTFIT_COLORS[aliased] };
  }
  if (!SAFE_COLOR_LABEL_RE.test(aliased)) {
    return { ok: false, error: `Invalid clothing color: "${cleaned}".` };
  }
  return { ok: true, color: aliased, colorHex: null };
}

function cloneIncidentState(currentIncident) {
  const base = isPlainObject(currentIncident) ? structuredClone(currentIncident) : {};
  const fields = isPlainObject(base.fields) ? base.fields : {};
  const descriptions = isPlainObject(base.descriptions) ? base.descriptions : {};
  const distress = isPlainObject(base.distress) ? base.distress : {};
  const revision = isPlainObject(base.revision) ? base.revision : {};

  return {
    ...base,
    fields,
    descriptions: {
      caller: isPlainObject(descriptions.caller) ? descriptions.caller : {},
      other: isPlainObject(descriptions.other) ? descriptions.other : {},
    },
    changes: Array.isArray(base.changes) ? base.changes : [],
    review: typeof base.review === 'string' ? base.review : null,
    locationNeedsReview: Boolean(base.locationNeedsReview),
    proposedAction: isPlainObject(base.proposedAction) ? base.proposedAction : null,
    distress: {
      stated: isPlainObject(distress.stated) ? distress.stated : null,
      observation: isPlainObject(distress.observation) ? distress.observation : null,
    },
    revision: {
      messageSequence: Number.isSafeInteger(revision.messageSequence) ? revision.messageSequence : 0,
      editSequence: Number.isSafeInteger(revision.editSequence) ? revision.editSequence : 0,
    },
  };
}

function buildAuthoritativeSource(sourceTurn, fallbackQuote = null) {
  const turn = isPlainObject(sourceTurn) ? sourceTurn : {};
  const rawId = turn.id ?? turn.messageId ?? null;
  const messageId = typeof rawId === 'string' && rawId.trim() ? rawId.trim().slice(0, 80) : null;
  const occurredAtCandidate = turn.occurredAt ?? turn.createdAt ?? null;
  const occurredAt =
    Number.isSafeInteger(occurredAtCandidate) && occurredAtCandidate >= 0 ? occurredAtCandidate : null;
  const createdAtCandidate = turn.createdAt ?? occurredAt ?? null;
  const createdAt =
    Number.isSafeInteger(createdAtCandidate) && createdAtCandidate >= 0 ? createdAtCandidate : null;
  const seq = Number.isSafeInteger(turn.seq) && turn.seq >= 0 ? turn.seq : null;
  const turnText = sanitizeText(turn.text ?? turn.quote, 240);
  const quote = sanitizeText(fallbackQuote, 240) ?? turnText ?? null;

  return {
    messageId,
    occurredAt,
    createdAt,
    ...(seq !== null ? { seq } : {}),
    quote,
  };
}

function validateOptionalString(rawArgs, key, maxLen = 240) {
  if (rawArgs[key] === undefined || rawArgs[key] === null) {
    return { provided: false, ok: true, value: null };
  }
  if (typeof rawArgs[key] !== 'string') {
    return { provided: true, ok: false, error: `${key} must be a string.` };
  }
  const value = sanitizeText(rawArgs[key], maxLen);
  return { provided: Boolean(value), ok: true, value };
}

function validateOptionalEnum(rawArgs, key, allowedValues) {
  if (rawArgs[key] === undefined || rawArgs[key] === null || rawArgs[key] === '') {
    return { provided: false, ok: true, value: null };
  }
  if (typeof rawArgs[key] !== 'string') {
    return { provided: true, ok: false, error: `${key} must be a string.` };
  }
  const normalized = rawArgs[key].trim().toLowerCase();
  if (!allowedValues.includes(normalized)) {
    return {
      provided: true,
      ok: false,
      error: `${key} must be one of: ${allowedValues.join(', ')}.`,
    };
  }
  return { provided: true, ok: true, value: normalized };
}

function applyUpdateIncidentFacts(next, rawArgs, sourceTurn) {
  if (!isPlainObject(rawArgs)) {
    return { ok: false, error: 'update_incident_facts arguments must be a JSON object.' };
  }

  const evidenceCheck = validateOptionalString(rawArgs, 'evidenceQuote', 240);
  if (!evidenceCheck.ok) return evidenceCheck;
  const source = buildAuthoritativeSource(sourceTurn, evidenceCheck.value);

  // Support canonical names (plus clean aliases for resilient calling).
  const summaryRaw = rawArgs.summary !== undefined ? rawArgs.summary : rawArgs.incident;
  const locationRaw = rawArgs.incidentLocation !== undefined ? rawArgs.incidentLocation : rawArgs.location;
  const areaRaw = rawArgs.initialArea !== undefined ? rawArgs.initialArea : rawArgs.area;
  const unitRaw = rawArgs.unitOrLandmark !== undefined ? rawArgs.unitOrLandmark : rawArgs.unit;
  const threatRaw = rawArgs.ongoingThreat !== undefined ? rawArgs.ongoingThreat : rawArgs.threat;

  const normalizedArgs = {
    summary: summaryRaw,
    incidentCategory: rawArgs.incidentCategory,
    incidentLocation: locationRaw,
    initialArea: areaRaw,
    unitOrLandmark: unitRaw,
    callerLocation: rawArgs.callerLocation,
    ongoingThreat: threatRaw,
    threatDetail: rawArgs.threatDetail,
    injuries: rawArgs.injuries,
    injuryDetail: rawArgs.injuryDetail,
    suspectOnScene: rawArgs.suspectOnScene,
    weaponMentioned: rawArgs.weaponMentioned,
    scamBank: rawArgs.scamBank,
    scamTransferTiming: rawArgs.scamTransferTiming,
    scamAmount: rawArgs.scamAmount,
    additionalDetail: rawArgs.additionalDetail,
  };

  if (
    rawArgs.locationUncertain !== undefined &&
    rawArgs.locationUncertain !== null &&
    typeof rawArgs.locationUncertain !== 'boolean'
  ) {
    return { ok: false, error: 'locationUncertain must be a boolean.' };
  }

  const summary = validateOptionalString(normalizedArgs, 'summary', 260);
  const category = validateOptionalEnum(normalizedArgs, 'incidentCategory', VALID_INCIDENT_CATEGORIES);
  const incidentLocation = validateOptionalString(normalizedArgs, 'incidentLocation', 200);
  const initialArea = validateOptionalString(normalizedArgs, 'initialArea', 120);
  const unitOrLandmark = validateOptionalString(normalizedArgs, 'unitOrLandmark', 120);
  const callerLocation = validateOptionalString(normalizedArgs, 'callerLocation', 200);
  const ongoingThreat = validateOptionalEnum(normalizedArgs, 'ongoingThreat', VALID_THREAT_STATES);
  const threatDetail = validateOptionalString(normalizedArgs, 'threatDetail', 220);
  const injuries = validateOptionalEnum(normalizedArgs, 'injuries', VALID_INJURY_STATES);
  const injuryDetail = validateOptionalString(normalizedArgs, 'injuryDetail', 220);
  const suspectOnScene = validateOptionalEnum(normalizedArgs, 'suspectOnScene', VALID_SUSPECT_ON_SCENE);
  const weaponMentioned = validateOptionalString(normalizedArgs, 'weaponMentioned', 120);
  const scamBank = validateOptionalString(normalizedArgs, 'scamBank', 100);
  const scamTransferTiming = validateOptionalString(normalizedArgs, 'scamTransferTiming', 140);
  const scamAmount = validateOptionalString(normalizedArgs, 'scamAmount', 80);
  const additionalDetail = validateOptionalString(normalizedArgs, 'additionalDetail', 240);

  for (const check of [
    summary,
    category,
    incidentLocation,
    initialArea,
    unitOrLandmark,
    callerLocation,
    ongoingThreat,
    threatDetail,
    injuries,
    injuryDetail,
    suspectOnScene,
    weaponMentioned,
    scamBank,
    scamTransferTiming,
    scamAmount,
    additionalDetail,
  ]) {
    if (!check.ok) return check;
  }

  const locationUncertainProvided = typeof rawArgs.locationUncertain === 'boolean';
  const anyFactProvided =
    summary.provided ||
    category.provided ||
    incidentLocation.provided ||
    initialArea.provided ||
    unitOrLandmark.provided ||
    callerLocation.provided ||
    ongoingThreat.provided ||
    threatDetail.provided ||
    injuries.provided ||
    injuryDetail.provided ||
    suspectOnScene.provided ||
    weaponMentioned.provided ||
    scamBank.provided ||
    scamTransferTiming.provided ||
    scamAmount.provided ||
    additionalDetail.provided ||
    locationUncertainProvided;

  if (!anyFactProvided) {
    return { ok: false, error: 'At least one incident fact field must be provided.' };
  }

  const updatedFields = [];

  if (summary.provided) {
    next.fields.incident = {
      value: summary.value,
      status: 'caller-reported',
      evidence: evidenceCheck.value ?? source.quote,
      source,
    };
    updatedFields.push('incident');
  }

  if (category.provided) {
    next.fields.category = {
      kind: category.value,
      value: INCIDENT_CATEGORY_LABELS[category.value],
      status: 'caller-reported',
      source,
    };
    updatedFields.push('category');
  }

  // Resilient location promotion: if Gemini placed a full block/street/landmark address
  // (e.g. "Block 183 Toa Payoh Central, Lift Lobby B") into unitOrLandmark while omitting
  // incidentLocation (or only supplying a planning area), promote it into incidentLocation
  // and split out any remaining unit/lobby cleanly.
  let effectiveArea = initialArea;
  let effectiveLocation = incidentLocation;
  let effectiveUnit = unitOrLandmark;

  if (unitOrLandmark.provided && rawArgs.locationUncertain !== true) {
    const locationOmitted = !incidentLocation.provided;
    const locationIsOnlyArea =
      incidentLocation.provided && isPurePlanningAreaText(incidentLocation.value);

    if (locationOmitted || locationIsOnlyArea) {
      const promoted = extractPromotableAddressFromUnit(unitOrLandmark.value);
      if (promoted) {
        const existingLoc = next.fields.location?.value ?? null;
        const existingLocIsWeak =
          !existingLoc ||
          next.fields.location?.uncertain === true ||
          isPurePlanningAreaText(existingLoc);

        if (locationIsOnlyArea || existingLocIsWeak || promoted.hasExplicitStreetOrBlock) {
          if (locationIsOnlyArea && !effectiveArea.provided) {
            effectiveArea = { provided: true, ok: true, value: incidentLocation.value };
          }
          effectiveLocation = { provided: true, ok: true, value: promoted.address };
          effectiveUnit = promoted.unit
            ? { provided: true, ok: true, value: promoted.unit }
            : { provided: false, ok: true, value: null };
        }
      }
    }
  }

  if (effectiveArea.provided) {
    next.fields.area = {
      value: effectiveArea.value,
      status: 'caller-reported',
      evidence: evidenceCheck.value ?? source.quote,
      source,
    };
    updatedFields.push('area');
  }

  if (effectiveLocation.provided) {
    const prevLocation = next.fields.location?.value ?? null;
    const textLooksUncertain = isUncertainLocationText(effectiveLocation.value);
    const isUncertain = rawArgs.locationUncertain === true || textLooksUncertain;

    next.fields.location = {
      value: effectiveLocation.value,
      status: isUncertain ? 'needs-clarification' : 'caller-reported',
      uncertain: isUncertain,
      needsClarification: isUncertain,
      evidence: evidenceCheck.value ?? source.quote,
      source,
    };
    next.locationNeedsReview = isUncertain;

    if (!prevLocation || normalizeComparable(prevLocation) !== normalizeComparable(effectiveLocation.value)) {
      next.changes.push({
        field: 'location',
        from: prevLocation,
        to: effectiveLocation.value,
        uncertain: isUncertain,
        occurredAt: source.occurredAt ?? Date.now(),
        source,
      });
    }
    updatedFields.push('location');
  } else if (locationUncertainProvided) {
    next.locationNeedsReview = rawArgs.locationUncertain;
    if (next.fields.location) {
      next.fields.location = {
        ...next.fields.location,
        uncertain: rawArgs.locationUncertain,
        needsClarification: rawArgs.locationUncertain,
        status: rawArgs.locationUncertain ? 'needs-clarification' : 'caller-reported',
        source,
      };
    }
    updatedFields.push('locationNeedsReview');
  }

  if (effectiveUnit.provided) {
    const prevUnit = next.fields.unit?.value ?? null;
    next.fields.unit = {
      value: effectiveUnit.value,
      status: 'caller-reported',
      evidence: evidenceCheck.value ?? source.quote,
      source,
    };
    if (prevUnit && normalizeComparable(prevUnit) !== normalizeComparable(effectiveUnit.value)) {
      next.changes.push({
        field: 'unit',
        from: prevUnit,
        to: effectiveUnit.value,
        occurredAt: source.occurredAt ?? Date.now(),
        source,
      });
    }
    updatedFields.push('unit');
  }

  if (callerLocation.provided) {
    next.fields.callerLocation = {
      value: callerLocation.value,
      status: 'caller-reported',
      evidence: evidenceCheck.value ?? source.quote,
      source,
    };
    updatedFields.push('callerLocation');
  }

  if (ongoingThreat.provided || threatDetail.provided) {
    const kind = ongoingThreat.provided ? ongoingThreat.value : (next.fields.threat?.kind ?? 'unknown');
    next.fields.threat = {
      kind,
      value: THREAT_STATE_LABELS[kind] ?? 'Unknown',
      status: 'caller-reported',
      evidence: threatDetail.value ?? evidenceCheck.value ?? next.fields.threat?.evidence ?? source.quote,
      source,
    };
    if (kind === 'active') {
      next.review = 'immediate-threat';
    } else if ((kind === 'ended' || kind === 'denied') && next.review === 'immediate-threat') {
      next.review = null;
    }
    updatedFields.push('threat');
  }

  if (injuries.provided || injuryDetail.provided) {
    const kind = injuries.provided ? injuries.value : (next.fields.injuries?.kind ?? 'unknown');
    next.fields.injuries = {
      kind,
      value: INJURY_STATE_LABELS[kind] ?? 'Unknown',
      status: 'caller-reported',
      evidence: injuryDetail.value ?? evidenceCheck.value ?? next.fields.injuries?.evidence ?? source.quote,
      source,
    };
    updatedFields.push('injuries');
  }

  if (suspectOnScene.provided) {
    next.fields.suspectOnScene = {
      kind: suspectOnScene.value,
      value: SUSPECT_ON_SCENE_LABELS[suspectOnScene.value],
      status: 'caller-reported',
      source,
    };
    updatedFields.push('suspectOnScene');
  }

  if (weaponMentioned.provided) {
    next.fields.weapon = {
      value: weaponMentioned.value,
      status: 'caller-reported',
      source,
    };
    updatedFields.push('weapon');
  }

  if (scamBank.provided) {
    next.fields.scamBank = {
      value: scamBank.value,
      status: 'caller-reported',
      source,
    };
    updatedFields.push('scamBank');
  }

  if (scamTransferTiming.provided) {
    next.fields.scamTransferTiming = {
      value: scamTransferTiming.value,
      status: 'caller-reported',
      source,
    };
    updatedFields.push('scamTransferTiming');
  }

  if (scamAmount.provided) {
    next.fields.scamAmount = {
      value: scamAmount.value,
      status: 'caller-reported',
      source,
    };
    updatedFields.push('scamAmount');
  }

  if (additionalDetail.provided) {
    next.fields.additionalDetail = {
      value: additionalDetail.value,
      status: 'caller-reported',
      source,
    };
    updatedFields.push('additionalDetail');
  }

  next.revision.editSequence += 1;

  return {
    ok: true,
    toolName: 'update_incident_facts',
    incident: next,
    distress: next.distress,
    delta: {
      updatedFields,
      locationNeedsReview: next.locationNeedsReview,
      review: next.review,
      locationChangesCount: next.changes.length,
    },
    toolResponse: {
      ok: true,
      recorded: true,
      updatedFields,
      locationNeedsReview: next.locationNeedsReview,
    },
  };
}

function validateGarmentItem(rawItem, source) {
  if (!isPlainObject(rawItem)) {
    return { ok: false, error: 'Clothing item must be an object.' };
  }
  if (typeof rawItem.slot !== 'string') {
    return { ok: false, error: 'Clothing slot is required and must be a string.' };
  }
  const slot = rawItem.slot.trim().toLowerCase();
  if (!VALID_CLOTHING_SLOTS.includes(slot)) {
    return {
      ok: false,
      error: `slot must be one of: ${VALID_CLOTHING_SLOTS.join(', ')}.`,
    };
  }
  const garment = sanitizeText(rawItem.garment, 60);
  if (!garment) {
    return { ok: false, error: 'garment is required and must be a non-empty string.' };
  }
  if (!SAFE_LABEL_RE.test(garment)) {
    return { ok: false, error: 'garment contains disallowed characters.' };
  }

  const colorResult = normalizeColor(rawItem.color);
  if (!colorResult.ok) return colorResult;

  let detail = null;
  if (rawItem.detail !== undefined && rawItem.detail !== null && rawItem.detail !== '') {
    if (typeof rawItem.detail !== 'string') {
      return { ok: false, error: 'Clothing detail must be a string.' };
    }
    detail = sanitizeText(rawItem.detail, 80);
    if (detail && /[<>`{}]/.test(detail)) {
      return { ok: false, error: 'Clothing detail contains disallowed characters.' };
    }
  }

  const label = [colorResult.color, garment].filter(Boolean).join(' ');
  return {
    ok: true,
    slot,
    record: {
      slot,
      garment,
      color: colorResult.color,
      colorHex: colorResult.colorHex,
      detail,
      label,
      source,
    },
  };
}

function applyRecordPersonDescription(next, rawArgs, sourceTurn) {
  if (!isPlainObject(rawArgs)) {
    return { ok: false, error: 'record_person_description arguments must be a JSON object.' };
  }

  const subjectCheck = validateOptionalEnum(rawArgs, 'subject', VALID_PERSON_SUBJECTS);
  if (!subjectCheck.ok || !subjectCheck.provided) {
    return {
      ok: false,
      error: subjectCheck.ok ? `subject must be one of: ${VALID_PERSON_SUBJECTS.join(', ')}.` : subjectCheck.error,
    };
  }

  const evidenceCheck = validateOptionalString(rawArgs, 'evidenceQuote', 240);
  if (!evidenceCheck.ok) return evidenceCheck;
  const source = buildAuthoritativeSource(sourceTurn, evidenceCheck.value);

  const rawItems =
    Array.isArray(rawArgs.items) && rawArgs.items.length > 0
      ? rawArgs.items
      : [
          {
            slot: rawArgs.slot,
            garment: rawArgs.garment,
            color: rawArgs.color,
            detail: rawArgs.detail,
          },
        ];

  if (rawArgs.items !== undefined && (!Array.isArray(rawArgs.items) || rawArgs.items.length === 0)) {
    return { ok: false, error: 'items must be a non-empty array when provided.' };
  }

  const validated = [];
  for (const rawItem of rawItems) {
    const res = validateGarmentItem(rawItem, source);
    if (!res.ok) return res;
    validated.push(res);
  }

  const subject = subjectCheck.value;
  const updatedSlots = [];
  for (const { slot, record } of validated) {
    next.descriptions[subject][slot] = record;
    updatedSlots.push(slot);
  }

  next.revision.editSequence += 1;

  return {
    ok: true,
    toolName: 'record_person_description',
    incident: next,
    distress: next.distress,
    delta: {
      subject,
      updatedSlots,
    },
    toolResponse: {
      ok: true,
      recorded: true,
      subject,
      updatedSlots,
    },
  };
}

function applyRecordCallerFeeling(next, rawArgs, sourceTurn) {
  if (!isPlainObject(rawArgs)) {
    return { ok: false, error: 'record_caller_feeling arguments must be a JSON object.' };
  }

  if (typeof rawArgs.feeling !== 'string' || !rawArgs.feeling.trim()) {
    return { ok: false, error: `feeling is required and must be one of: ${VALID_FEELINGS.join(', ')}.` };
  }

  const rawKey = rawArgs.feeling.trim().toLowerCase();
  const canonical = FEELING_SYNONYMS[rawKey];
  if (!canonical) {
    return {
      ok: false,
      error: `feeling must map to one of: ${VALID_FEELINGS.join(', ')}.`,
    };
  }

  const quoteCheck = validateOptionalString(rawArgs, 'quote', 240);
  if (!quoteCheck.ok || !quoteCheck.provided) {
    return {
      ok: false,
      error: 'quote is required and must be a non-empty verbatim caller quote.',
    };
  }

  const rawFeelingCheck = validateOptionalString(rawArgs, 'rawFeeling', 48);
  if (!rawFeelingCheck.ok) return rawFeelingCheck;

  const source = buildAuthoritativeSource(sourceTurn, quoteCheck.value);
  const stated = {
    feeling: canonical,
    rawFeeling: rawFeelingCheck.value ?? rawKey,
    portrait: canonical,
    quote: quoteCheck.value,
    turnId: source.messageId,
    messageId: source.messageId,
    occurredAt: source.occurredAt,
    source,
  };

  // Strictly update stated feeling only — NEVER touch tentative acoustic observation.
  next.distress = {
    stated,
    observation: next.distress.observation ?? null,
  };
  next.revision.editSequence += 1;

  return {
    ok: true,
    toolName: 'record_caller_feeling',
    incident: next,
    distress: next.distress,
    delta: {
      statedFeeling: canonical,
      turnId: source.messageId,
    },
    toolResponse: {
      ok: true,
      recorded: true,
      feeling: canonical,
    },
  };
}

function applyProposePoliceAction(next, rawArgs, sourceTurn) {
  if (!isPlainObject(rawArgs)) {
    return { ok: false, error: 'propose_police_action arguments must be a JSON object.' };
  }

  const typeCheck = validateOptionalEnum(rawArgs, 'type', VALID_POLICE_ACTIONS);
  if (!typeCheck.ok || !typeCheck.provided) {
    return {
      ok: false,
      error: `type must be an SPF police action: ${VALID_POLICE_ACTIONS.join(', ')}.`,
    };
  }

  const summaryCheck = validateOptionalString(rawArgs, 'summary', 180);
  if (!summaryCheck.ok || !summaryCheck.provided) {
    return { ok: false, error: 'summary is required and must be a non-empty string.' };
  }

  const reasonCheck = validateOptionalString(rawArgs, 'reason', 300);
  if (!reasonCheck.ok || !reasonCheck.provided) {
    return { ok: false, error: 'reason is required and must be a non-empty string.' };
  }

  let guidanceSteps = [];
  if (rawArgs.guidanceSteps !== undefined && rawArgs.guidanceSteps !== null) {
    if (!Array.isArray(rawArgs.guidanceSteps)) {
      return { ok: false, error: 'guidanceSteps must be an array of strings.' };
    }
    const cleanedSteps = [];
    for (const step of rawArgs.guidanceSteps.slice(0, 8)) {
      if (typeof step !== 'string') {
        return { ok: false, error: 'Each guidance step must be a string.' };
      }
      const cleaned = sanitizeText(step, 160);
      if (cleaned) cleanedSteps.push(cleaned);
    }
    guidanceSteps = cleanedSteps;
  }

  const source = buildAuthoritativeSource(sourceTurn, null);

  // Proposal only — NEVER mutates approved dispatch or guidance state.
  next.proposedAction = {
    type: typeCheck.value,
    label: POLICE_ACTION_LABELS[typeCheck.value],
    summary: summaryCheck.value,
    reason: reasonCheck.value,
    guidanceSteps,
    status: 'proposed',
    requiresOperatorApproval: true,
    proposedAt: source.occurredAt ?? Date.now(),
    source,
  };
  next.revision.editSequence += 1;

  return {
    ok: true,
    toolName: 'propose_police_action',
    incident: next,
    distress: next.distress,
    delta: {
      proposedActionType: typeCheck.value,
      requiresOperatorApproval: true,
    },
    toolResponse: {
      ok: true,
      recorded: true,
      status: 'pending_operator_review',
      dispatched: false,
      message:
        'Logged for human operator review only. No officers have been dispatched yet — do NOT tell the caller officers are en route or notified.',
    },
  };
}

/**
 * Deterministically validates and applies a Gemini 4 Live structured extraction tool call.
 * Pure function: never mutates `currentIncident` and rejects malformed payloads with `{ ok: false, error }`.
 */
export function applyToolCall(currentIncident, toolName, rawArgs, sourceTurn = null) {
  if (typeof toolName !== 'string' || !toolName.trim()) {
    return { ok: false, error: 'toolName must be a non-empty string.' };
  }

  const next = cloneIncidentState(currentIncident);
  const name = toolName.trim();

  switch (name) {
    case 'update_incident_facts':
      return applyUpdateIncidentFacts(next, rawArgs, sourceTurn);
    case 'record_person_description':
      return applyRecordPersonDescription(next, rawArgs, sourceTurn);
    case 'record_caller_feeling':
      return applyRecordCallerFeeling(next, rawArgs, sourceTurn);
    case 'propose_police_action':
      return applyProposePoliceAction(next, rawArgs, sourceTurn);
    default:
      return { ok: false, error: `Unknown extraction tool: ${name}.` };
  }
}

/**
 * Deterministically validates and applies a tentative browser-side RMS acoustic cue.
 * Strictly separate from caller-stated feelings (`distress.stated`) and never mutates
 * incident facts, threat severity, or dispatch state.
 */
export function applyAcousticCue(currentIncident, payload = {}) {
  if (!isPlainObject(payload)) {
    return { ok: false, error: 'Acoustic cue payload must be an object.' };
  }

  const voiceCue = typeof payload.voiceCue === 'string' ? payload.voiceCue.trim().toLowerCase() : '';
  if (voiceCue !== 'quieter') {
    return { ok: false, error: 'voiceCue must be "quieter".' };
  }

  const rawDrop = payload.voiceLevelDropDb ?? payload.dropDb;
  if (typeof rawDrop !== 'number' || !Number.isFinite(rawDrop) || rawDrop < 4 || rawDrop > 60) {
    return { ok: false, error: 'voiceLevelDropDb must be a finite number between 4 and 60.' };
  }

  const dropDb = Math.round(rawDrop);
  const next = cloneIncidentState(currentIncident);
  const source = buildAuthoritativeSource(payload.sourceTurn ?? null, null);

  const observation = {
    voiceCue: 'quieter',
    dropDb,
    voiceLevelDropDb: dropDb,
    label: 'Voice became quieter',
    summary: `Voice became quieter — speech level dropped about ${dropDb} dB from the previous comparable caller turn. The cause is uncertain.`,
    turnId: source.messageId,
    messageId: source.messageId,
    occurredAt: source.occurredAt,
    recordedAt: Date.now(),
    source,
  };

  next.distress = {
    stated: next.distress.stated ?? null,
    observation,
  };
  next.revision.editSequence += 1;

  return {
    ok: true,
    incident: next,
    distress: next.distress,
    observation,
    delta: {
      voiceCue: 'quieter',
      voiceLevelDropDb: dropDb,
      turnId: source.messageId,
    },
  };
}
