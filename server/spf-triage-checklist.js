// A checklist entry describes an evidenced field, its displayed gap, and
// whether the server should ask about it before moving to an action.
export function checklistQuestion(checklist, fields, context = {}) {
  for (const entry of checklist) {
    if (entry.question && entry.needsAnswer(fields, context)) return entry.question;
  }
  return null;
}

export function projectChecklistFields(checklist, { fields, changes }, context = {}) {
  return checklist.flatMap(entry => {
    const fact = fields[entry.field];
    const available = fact?.status === 'confirmed';
    const row = { label: entry.label };
    if (entry.displayLabel) row.displayLabel = entry.displayLabel;
    if (fact) {
      const display = item => ({
        value: entry.format?.(item.value) ?? item.value,
        evidence: item.evidence,
        uncertain: item.status === 'uncertain',
      });
      Object.assign(row, display(fact));
      const seen = new Set([fact.value]);
      row.superseded = changes.filter(change => change.field === entry.field && change.previous)
        .reverse().flatMap(({ previous }) => {
          if (seen.has(previous.value)) return [];
          seen.add(previous.value);
          return [display(previous)];
        });
    }
    const gaps = [
      ...(!available && entry.gap ? [entry.gap] : []),
      ...(entry.gaps?.(fields, context) ?? []),
    ];
    if (gaps.length) row.gaps = gaps;
    if (entry.rows?.length) {
      row.rows = projectChecklistFields(entry.rows, { fields, changes }, context);
      const relatedGaps = row.rows.flatMap(child => !child.value || child.uncertain ? child.gaps ?? [] : []);
      if (relatedGaps.length) row.gaps = [...(row.gaps ?? []), ...relatedGaps];
      row.rows = row.rows.filter(child => child.value || child.rows?.length);
    }
    const location = fact && context.location?.(entry.field, fact, entry.locationKind);
    if (location) row.location = location;
    return fact || row.rows?.length || row.gaps?.length ? [row] : [];
  });
}
