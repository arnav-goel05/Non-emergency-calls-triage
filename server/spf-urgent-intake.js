import { callerAssertions, callerClauses, malayAttribution } from './spf-caller-text.js';
import { isCuratedSingaporeLandmark, isPurePlanningAreaText } from './sg-geocoder.js';
import { normalizeSpokenAddress, spokenAddressNumber } from './spf-triage-location.js';
import { checklistQuestion, projectChecklistFields } from './spf-triage-checklist.js';

const neighbourQuestion = {
  route: 'neighbour-intake', text: 'Could you tell me what is happening now?',
};
const communityReferral = {
  id: 'neighbour-community-resolution',
  kind: 'guidance',
  title: 'Community mediation',
  text: 'If you feel safe doing so, you can talk to your neighbour calmly about the noise. If it continues, you can apply for voluntary mediation through the Community Mediation Centre.',
  officialSource: {
    label: 'MCCY Community Disputes Management Framework',
    url: 'https://www.mccy.gov.sg/sectors/community/community-disputes-management-framework/',
  },
};
const incidentLocation = {
  field: 'incidentLocation', label: 'Incident location', locationKind: 'incident', gap: 'Address or landmark',
};
const callerLocation = {
  field: 'callerLocation', label: 'Caller location', locationKind: 'caller',
};
const routineChecklist = [
  { field: 'complaint', label: 'Complaint', question: neighbourQuestion, needsAnswer: fields => !fields.complaintCurrent },
  { field: 'complaintTiming', label: 'Timing' },
  { field: 'complaintSafety', label: 'Current safety', gap: 'Whether anyone is in immediate danger' },
  incidentLocation,
  callerLocation,
];
const urgentChecklist = [
  incidentLocation,
  callerLocation,
  {
    field: 'immediateDanger', label: 'Current danger', gap: 'What is happening now',
    rows: [
      { field: 'injury', label: 'Injury or risk', gap: 'Whether anyone is injured or at risk' },
      { field: 'callerSafety', label: 'Caller safety', gap: 'Whether the caller is safe' },
    ],
  },
];

const malayLocationPatterns = [
  ['callerLocation', /(?:^|,)\s*(?:(?:kami|saya) (?:tinggal |berada )?|alamat (?:saya|kami) )di\s+(?<place>(?:blok|block|blk)\s+.+)/gi],
  ['incidentLocation', /(?:^|,)\s*(?:bunyi|kejadian|bising)(?: itu)? (?:(?:berlaku )?di|datang dari)\s+(?<place>(?:blok|block|blk)\s+.+)/gi],
];
const locationPatterns = [
  ['callerLocation', /\b(?:i(?:'m| am)|we(?:'re| are)|i(?:'ve| have) moved to|i live) (?:safely |currently |now )?(?:inside(?: (?:my|the|our) (?:flat|home|house)| with (?:the|my) door locked)?[,]? )?(?:at|in|near)\s+(?<place>.+)/gi],
  ['incidentLocation', /\b(?:(?:the (?:incident|incident location|incident address|address|neighbour)|it(?:'s| is)|this) (?:is |was |might be |could be )?(?:happening |taking place |located )?(?:at|in|near)|(?:the (?:incident )?(?:location|address) is)|(?:the (?:noise|shouting|fight|attack)|(?:my|the) door|it happened) (?:is |was )?(?:at|in|near)|(?:it is|it's) happening (?:at|in|near))\s+(?<place>.+)/gi],
];
const correction = /\b(?:correction|actually|i mean|rather|instead|sorry|the correct address)\b/i;
const explicitUncertainty = /\b(?:maybe|possibly|not sure|might be|could be|either|or|i think|somewhere)\b/i;
const specificPlace = /\b(?:\d{6}|(?:block|blk)\s+\d+[a-z]?\s+\p{L}[\p{L}'-]*|(?:road|street|avenue|drive|lane|crescent|close|place|way|walk|terrace|circuit|grove|rise|mall|centre|center|plaza|station|library|hospital|school|market|park|court|interchange|hub|tower|residences?|hotel))\b/iu;
const urgentBlockAddress = /^(?:\s*(?:actually[, ]+)?(?:(?:at|near|in)\s+)?|.*\b(?:fight|attack(?:ing)?|scream(?:ing)?|happening|door|shouting)\b[^.!?]*?\s+(?:at|near|in)\s+)(?<place>(?:block|blk|blok)\s+.+)/i;
const qualifiedSafety = /\b(?:as far as i (?:can tell|know)|i (?:think|guess|believe|assume)|seems?|sounds like|apparently|might|maybe|possibly|probably|not sure|can't tell|cannot tell)\b/i;
const outside = /\b(?:the door|my door|outside my flat|inside my flat)\b/i;
const injury = /\b(?:(?:someone|(?:no|every) ?one|nobody|everybody|he|she|they|i|we|my \w+) (?:is|are|am|was|were|got|has been|have been) (?:not )?(?:hurt|injured|bleeding|at risk)|there (?:are|were) no injuries)\b/i;
const malayUncertainty = /\b(?:mungkin|tak pasti|tidak pasti|maybe)[:, ]*$/i;
const inside = /^\s*(?:saya|kami) (?:masih )?(?:di )?dalam(?: rumah)?,?\s*$/i;
const lockedInside = /^\s*(?:saya|kami) (?:masih )?(?:di )?dalam(?: rumah)?[,\s.!;…]+pintu(?: rumah)? (?:dah |sudah )?(?:berkunci|dikunci)\s*$/i;
const safety = /\b(?:(?:i|we) (?:am|are)|i'm|we're)\s+(?:not safe|unsafe|safe|inside(?: with (?:the|my) door locked)?|behind a locked door|locked inside(?: my flat)?)\b/i;
const noise = /\b(?:noise|noisy|(?:making|made) a racket|shouting|loud music|banging|quarrelling|disturbance)\b/i;
const malayNoise = /^(?:bunyi (?:sangat )?kuat|(?:jiran(?: saya| kami)? )?(?:(?:selalu|masih|sedang|sangat) )?(?:buat )?bising)\b/i;
const malayTiming = /\b(?:(?:pada waktu|setiap) (?:malam|pagi|petang)|malam ini|sekarang)\b/i;
const malaySafe = /^(?:(?:kami|kita) semua selamat|semua(?: orang)? selamat|(?:tiada|tidak ada|tak ada) (?:sesiapa (?:yang )?dalam )?bahaya)(?: sekarang)?$/i;
const safetyReport = /\b(?:kata|berkata|katanya|(?:mem)?beritahu|diberitahu|told me|said|says)\b/i;
const safetyContradiction = /\b(?:(?:tidak|tak|belum|kurang|bukan) (?:rasa |berasa )?selamat|berbahaya|(?:masih |sedang )?dalam bahaya|unsafe|not safe)\b/i;
const languageRequest = /^\s*(?:boleh cakap (?:bahasa )?melayu|english please|please switch (?:back )?to english)\s*[,?.!]\s*/i;
const malayQualifier = /\b(?:cakap|mungkin|kalau|jika|tak pasti|tidak pasti|semalam|dulu|maybe)\b/i;
const noiseEnquiry = /\b(?:what (?:can|should) i do|how (?:can|do|should) i|can i talk to someone)\b/i;
const currentTime = /\b(?:right now|at (?:the|this) moment|currently)\b/i;
const noCurrentNoise = /\b(?:it(?:'s| is) (?:quiet|silent)|(?:he|she|they) (?:has|have) stopped|(?:there is|there's) no (?:noise|shouting))\b/i;
const timing = /\b(?:(?:every|each|most) (?:day|night|evening|morning)|(?:last|this|all) (?:night|evening|morning)|(?:tonight|today|yesterday)|(?:keeps|keep) shouting)\b/i;
const noImmediateDanger = /^(?:(?:no[ ,]+)?(?:(?:no one|nobody) is in (?:immediate )?danger|(?:everyone|everybody) is safe)|there(?:'s| is) no (?:immediate )?(?:danger|threat)|(?:it(?:'s| is)|this is) (?:just|only) (?:the )?(?:noise|loud music))$/i;
const safetyContext = /\b(?:danger|threats?|(?:everyone|everybody) is safe)\b/i;
const negatedNoise = /\b(?:no (?:more |current )?(?:noise|loud music|shouting)|(?:isn't|aren't|not) (?:playing loud music|shouting|banging|quarrelling|making noise))\b/i;
const compare = value => normalizeSpokenAddress(value).toLowerCase().replace(/\bblock\b/g, 'blk').replace(/\s+/g, ' ').trim();

// An unfamiliar clause can qualify or retract a safety answer across
// punctuation. Accept only complete, independent facts alongside it.
const noiseStatement = new RegExp(malayNoise.source + '(?: sangat)?(?: ' + malayTiming.source + ')?$', 'i');
const timingStatement = new RegExp('^' + malayTiming.source + '$', 'i');
function directMalaySafety(text) {
  const parts = text.split(/[,;.!…\n]/).map(part => part.trim());
  for (let index = 0; index < parts.length; index++) {
    const phrase = parts[index];
    if (!phrase || malaySafe.test(phrase) || noiseStatement.test(phrase) || timingStatement.test(phrase) ||
        /^anak (?:saya|kami) (?:tak|tidak) boleh tidur$/i.test(phrase)) continue;
    const address = /^(?:kami|saya) (?:tinggal |berada )?di (.+)$/i.exec(phrase);
    if (!address) return false;
    // Spoken block numbers need the following street for disambiguation.
    const block = /^(?:block|blk) \d+[a-z]? (.+)$/i;
    let place = normalizeSpokenAddress(address[1]);
    if (!block.test(place) && parts[index + 1]) {
      place = normalizeSpokenAddress(address[1] + ', ' + parts[++index]);
    }
    const area = block.exec(place)?.[1];
    if (!area || !isPurePlanningAreaText(area.replace(/ (?:central|street \d+|avenue \d+)$/i, ''))) return false;
  }
  return true;
}

export function createSpfUrgentIntake(ledger, locations) {
  const conflicts = new Map();
  let pendingInside;
  let pendingQualifier;

  function propose(field, current, match, start, { corrected = false, uncertain = false } = {}) {
    const evidence = current.evidence(start, start + match.length);
    return ledger.propose({ field, value: match, evidence, correction: corrected, uncertain },
      ({ text }) => text === match ? { value: match, affectsRouting: false } : null);
  }

  function captureLocations(current, clause, urgent, qualified) {
    const text = clause.text.replace(/[’‘]/g, "'");
    const patterns = urgent || safetyReport.test(text) || malayQualifier.test(text) ? locationPatterns : [...locationPatterns, ...malayLocationPatterns];
    for (const [field, pattern] of patterns) {
      // A role-specific prefix at the start of a subsequent phrase must remain visible.
      const candidates = text.split(/\s+(?:and|but)\s+(?=(?:i|we|it|this|the)\b)|[,](?=\s*(?:i|we|it|this|the)\b)/i);
      let offset = 0;
      for (const candidate of candidates) {
        const index = text.indexOf(candidate, offset);
        offset = index + candidate.length;
        const explicitMatch = [...candidate.matchAll(pattern)].at(-1);
        const match = explicitMatch ?? (urgent && field === 'incidentLocation' && !candidate.match(locationPatterns[0][1])
          ? urgentBlockAddress.exec(candidate) : null);
        if (!match || /\b(?:not|never|isn't|wasn't)\s*$/i.test(candidate.slice(0, match.index))) continue;
        const raw = match.groups.place.trim();
        // Keep a conjunction inside the house number before looking for the end of the place.
        const prefixLength = spokenAddressNumber(raw)?.length ?? /^(?:block|blk|blok)\s+\d+[a-z]?(?=,)/i.exec(raw)?.[0].length ?? 0;
        const tail = raw.slice(prefixLength);
        const separator = prefixLength ? /^,\s*/.exec(tail)?.[0] ?? '' : '';
        const suffix = separator + tail.slice(separator.length).split(/[,;]|\s+(?:and|with|but)\s+|\s+not\s+/i)[0];
        const place = (raw.slice(0, prefixLength) + suffix).trim();
        const lookup = normalizeSpokenAddress(place);
        if (!explicitMatch && !/^(?:block|blk)\s+\d+[a-z]?\s+/i.test(lookup)) continue;
        if (!place || outside.test(place) || !(specificPlace.test(lookup) ||
          isCuratedSingaporeLandmark(lookup) || isPurePlanningAreaText(place) || place.split(/\s+or\s+/i).some(isPurePlanningAreaText))) continue;
        const corrected = correction.test(text.slice(0, index + match.index));
        const uncertain = qualified || explicitUncertainty.test(candidate);
        const previous = ledger.get(field);
        const samePlace = previous && compare(previous.value) === compare(place);
        const morePrecise = previous && isPurePlanningAreaText(previous.value) && compare(place).includes(compare(previous.value));
        if (previous?.status === 'confirmed' && (uncertain || !samePlace && !corrected && !morePrecise)) {
          conflicts.set(field, { value: place, evidence: current.evidence(
            clause.start + index + match.index + match[0].lastIndexOf(place),
            clause.start + index + match.index + match[0].lastIndexOf(place) + place.length,
          ) });
          locations.clear(field);
          continue;
        }
        const start = clause.start + index + match.index + match[0].lastIndexOf(place);
        if (propose(field, current, current.text.slice(start, start + place.length), start, { corrected, uncertain }).ok) {
          conflicts.delete(field);
        }
      }
    }
  }

  function capture(current, { urgent, safetyPending, safetyConcern, safetyAnswer }) {
    const assertions = callerAssertions(current.text, { omitReportedClaims: true });
    // Mask only an introductory language request, retaining evidence offsets.
    const text = urgent ? assertions : assertions.replace(languageRequest, prefix => ' '.repeat(prefix.length));
    const qualifiedSafetyReply = !urgent && (safetyReport.test(text) || text.split(/[,;.!?…\n]/).some(part =>
      !malaySafe.test(part.trim()) && safetyContradiction.test(part)));
    const clauses = callerClauses(text);
    const priorInside = pendingInside;
    pendingInside = undefined;
    for (const [index, clause] of clauses.entries()) {
      const statement = clause.text.trim().replace(/[’‘]/g, "'");
      if (!statement) continue;
      const previous = pendingInside;
      pendingInside = undefined;
      const qualifier = pendingQualifier;
      const boundary = text.slice(clause.end, clauses[index + 1]?.start);
      // Only a pause or unfinished excerpt carries the speaker's framing forward.
      const paused = !boundary || /^(?:…+|\.{2,}|\n+)$/.test(boundary);
      pendingQualifier = urgent && paused && !clause.question && malayAttribution.test(statement)
        ? statement : undefined;
      if (clause.question || qualifier && !malayUncertainty.test(qualifier)) continue;
      const qualified = Boolean(qualifier);
      const start = clause.start + clause.text.search(/\S/);
      if (urgent && !qualified) {
        // Keep a single contiguous span within an excerpt. Across excerpts
        // the ledger joins the original evidence spans with a newline.
        if (previous) {
          const pair = current.text.slice(previous.start, start + statement.length);
          if (lockedInside.test(pair)) propose('callerSafety', current, pair, previous.start);
        } else if (index === 0 && priorInside) {
          const evidence = [...priorInside.evidence, ...current.evidence(start, start + statement.length)];
          ledger.propose({ field: 'callerSafety', evidence }, ({ text }) =>
            lockedInside.test(text) ? { value: text, affectsRouting: false } : null);
        }
        if (inside.test(statement)) {
          pendingInside = { start, evidence: current.evidence(start, clause.end + boundary.length) };
        }
      }
      const attributed = safetyReport.test(statement) || malayQualifier.test(statement);
      captureLocations(current, clause, urgent, qualified);
      // A block address and the locked-door statement may share a single caption.
      // Only strip an address the location parser confirmed, never arbitrary speech.
      if (urgent && !qualified && !attributed) {
        const address = ledger.get('incidentLocation');
        if (address?.status === 'confirmed' && statement.startsWith(address.value + ',') &&
            !malayAttribution.test(address.value)) {
          const tail = statement.slice(address.value.length + 1).trimStart();
          if (lockedInside.test(tail)) propose('callerSafety', current, tail, start + statement.length - tail.length);
        }
      }
      const fields = urgent ? [['injury', injury], ['callerSafety', safety], ['callerSafety', lockedInside]]
        : [['complaint', noise], ['complaintTiming', timing]];
      const uncertain = qualified || qualifiedSafety.test(statement);
      if (!urgent) {
        // The provider may join a safety assertion, complaint and address
        // with commas. Preserve their independent original source spans.
        if (!attributed && !uncertain) {
          for (const part of clause.text.matchAll(/[^,]+/g)) {
            const phrase = part[0].trim();
            const at = clause.start + part.index + part[0].indexOf(phrase);
            if (malaySafe.test(phrase) && directMalaySafety(text) && !qualifiedSafetyReply && !safetyPending && !safetyConcern && !safetyAnswer) {
              propose('complaintSafety', current, phrase, at);
            }
            if (malayNoise.test(phrase)) propose('complaint', current, phrase, at);
            const when = malayTiming.exec(phrase);
            if (when && (malayNoise.test(phrase) || when[0] === phrase)) {
              propose('complaintTiming', current, when[0], at + when.index);
            }
          }
        }
        const literal = current.text.slice(start, start + statement.length);
        if (currentTime.test(statement) && (noise.test(statement) || noCurrentNoise.test(statement))) {
          propose('complaintCurrent', current, literal, start, { uncertain });
        }
        const confirmedSafe = !qualifiedSafetyReply && noImmediateDanger.test(statement);
        if (!safetyPending && !safetyAnswer && (confirmedSafe || uncertain && safetyContext.test(statement))) {
          propose('complaintSafety', current, literal, start, { uncertain: !confirmedSafe });
        }
      }
      for (const [field, cue] of fields) {
        const match = cue.exec(clause.text.replace(/[’‘]/g, "'"));
        if (!match || field === 'complaint' && (negatedNoise.test(statement) || noiseEnquiry.test(statement))) continue;
        const trimmed = clause.text.trim();
        const useClause = field === 'complaint' || uncertain || cue === lockedInside;
        const start = clause.start + (useClause ? clause.text.indexOf(trimmed) : match.index);
        const length = useClause ? trimmed.length : match[0].length;
        propose(field, current, current.text.slice(start, start + length), start, { uncertain });
      }
    }
    const safetyExcerpt = safetyConcern ?? safetyAnswer;
    if (safetyExcerpt) propose('complaintSafety', current, safetyExcerpt.text, safetyExcerpt.start, {
      uncertain: Boolean(safetyConcern),
    });
  }

  function project(handoff, transcript = []) {
    const urgent = handoff?.priority === 'urgent';
    const snapshot = ledger.snapshot();
    const fields = { ...snapshot.fields };
    if (urgent) {
      const anchors = handoff.evidence?.length ? handoff.evidence : handoff.evidenceIds.map(eventId => ({ eventId }));
      const danger = ledger.resolveEvidence(anchors);
      // A complete caption clause can trigger handoff before its excerpt is committed.
      const text = danger?.text ?? anchors.map(({ eventId, start, end }) =>
        transcript.find(fragment => fragment.eventId === eventId)?.text.slice(start ?? 0, end) ?? '').join('');
      if (text.trim()) fields.immediateDanger = {
        value: text.trim(), evidence: danger?.evidence ?? anchors,
        status: handoff.dangerConfirmed ? 'confirmed' : 'uncertain',
      };
    }
    for (const [field] of conflicts) {
      if (fields[field]) fields[field] = { ...fields[field], status: 'uncertain' };
    }
    return projectChecklistFields(urgent ? urgentChecklist : routineChecklist, { ...snapshot, fields }, {
      location: locations.update,
    }).map(row => {
      const field = [incidentLocation, callerLocation].find(entry => entry.label === row.label)?.field;
      const conflict = conflicts.get(field);
      if (conflict) return {
        ...row, rows: [{ label: 'Conflicting location', ...conflict, uncertain: true }],
        gaps: ['Confirm the location'],
      };
      return row;
    });
  }

  function referral() {
    const complaint = ledger.get('complaint');
    const safety = ledger.get('complaintSafety');
    const current = ledger.get('complaintCurrent');
    const timing = ledger.get('complaintTiming');
    const latestTiming = current ?? timing;
    const facts = [complaint, safety, latestTiming];
    if (facts.some(fact => fact?.status !== 'confirmed')) return null;
    return { ...communityReferral, evidence: facts.flatMap(fact => fact.evidence) };
  }

  return {
    capture, project, referral,
    question() {
      const { fields } = ledger.snapshot();
      if (fields.complaint?.status === 'confirmed' && malayNoise.test(fields.complaint.value)) {
        if (fields.complaintSafety?.status !== 'confirmed') {
          return { route: 'neighbour-safety:ms', text: 'Adakah sesiapa dalam bahaya sekarang?' };
        }
        if (!fields.complaintCurrent && !fields.complaintTiming) {
          if (noImmediateDanger.test(fields.complaintSafety.value)) {
            return { route: 'neighbour-intake', text: 'When is the noise happening?' };
          }
          return { route: 'neighbour-timing:ms', text: 'Bilakah bunyi bising itu berlaku?' };
        }
      }
      return checklistQuestion(routineChecklist, fields);
    },
  };
}
