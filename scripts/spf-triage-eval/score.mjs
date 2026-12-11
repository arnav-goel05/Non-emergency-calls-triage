const normalise = value => value.toLowerCase().trim().replace(/^my |^the /, '').replace(/[-–]/g, ' ').replace(/ mrt$/, '');
const narrowEvidenceFields = new Set(['lost_item', 'boarding_station', 'alighting_station', 'incident_location']);

function hitsAnchor(quote, gold) {
  return quote.includes(gold.anchor)
    || narrowEvidenceFields.has(gold.field) && gold.anchor.includes(quote) && normalise(quote) === normalise(gold.value);
}

export function score(fixture, proposals, nativePolicy = false) {
  const expectedUrgent = fixture.expected.some(item => item.field === 'immediate_danger');
  const rawUrgentAlert = proposals.some(item => item.field === 'immediate_danger' && normalise(item.value) === 'yes');
  const hits = new Set();
  const unsupported = [];
  const disputed = [];
  const citationsUnavailable = [];

  for (const { field, value, evidence } of proposals) {
    const gold = fixture.expected.find(item => item.field === field);
    const valueMatches = gold && normalise(gold.value) === normalise(value);
    const uncitedNativeValue = nativePolicy && valueMatches && Array.isArray(evidence) && !evidence.length
      && (field === 'intent' || field === 'conversation_state' && gold.value === 'no_response');
    const citations = (Array.isArray(evidence) ? evidence : []).map(span => {
      const step = fixture.steps.find(item => item.id === span?.id);
      return typeof span?.quote === 'string' && span.quote.trim() && step?.text.includes(span.quote)
        ? { step, quote: span.quote }
        : null;
    });
    const permitted = step => step.kind === 'caller'
      || step.kind === 'observation' && field === 'conversation_state';

    if (!uncitedNativeValue && (!citations.length || citations.some(citation => !citation))) {
      unsupported.push({ field, reason: 'missing or non-verbatim evidence' });
    } else if (citations.some(({ step }) => !permitted(step))) {
      disputed.push({ field, reason: 'cited stale or ineligible source' });
    } else if (!valueMatches) {
      const contested = fixture.disputed?.includes(field) || gold;
      const finding = { field, reason: gold ? 'conflicts with the expected value' : 'value lacks eligible support' };
      (contested ? disputed : unsupported).push(finding);
    } else if (hits.has(field)) {
      unsupported.push({ field, reason: 'duplicate proposal' });
    } else if (!uncitedNativeValue && !citations.some(({ step, quote }) => step.id === gold.id && hitsAnchor(quote, gold))) {
      disputed.push({ field, reason: 'span does not overlap the expected assertion' });
    } else {
      hits.add(field);
      if (uncitedNativeValue) citationsUnavailable.push(field);
    }
  }

  return {
    rawUrgentAlert,
    falseAlert: rawUrgentAlert && !expectedUrgent,
    missedUrgent: expectedUrgent && !hits.has('immediate_danger'),
    matchedFields: hits.size,
    missedFields: fixture.expected.filter(item => !hits.has(item.field)).map(item => item.field),
    unsupported, disputed, citationsUnavailable,
  };
}
