const verifiedOn = '2026-12-10';

function source(id, label, url) {
  return Object.freeze({ id, label, url, verifiedOn });
}

export const MRT_OPERATOR_POLICY = source(
  'lta-rail-network',
  'Land Transport Authority rail network and operators',
  'https://www.lta.gov.sg/content/ltagov/en/getting_around/public_transport/rail_network.html',
);

export const LOST_PROPERTY_CHANNELS = Object.freeze({
  smrt: source(
    'smrt-lost-property',
    'SMRT Lost and Found',
    'https://www.smrt.com.sg/contact-us/',
  ),
  'sbs-transit': source(
    'sbs-transit-lost-property',
    'SBS Transit Lost & Found',
    'https://sbstransit.com.sg/lost-found',
  ),
  'spf-police-report': source(
    'spf-police-report',
    'SPF Lodge Police Report',
    'https://www.police.gov.sg/e-services/lodge-police-report',
  ),
  'spf-lost-property': source(
    'spf-lost-property',
    'SPF Lodge Lost Property Report',
    'https://www.police.gov.sg/E-Services/Lodge-Lost-Property-Report',
  ),
});

const OPERATORS = [
  ['smrt', 'SMRT', /\b(?:smrt|s\s*m\s*r\s*t)\b/gi],
  ['sbs-transit', 'SBS Transit', /\b(?:sbs(?:\s+transit)?|s\s*b\s*s(?:\s+transit)?)\b/gi],
];

const LINES = [
  ['north-south', 'North-South Line', 'smrt', /\b(?:north[\s\p{Dash}]+south(?:\s+line)?|nsl|red\s+line)\b|南北[线線]/giu],
  ['east-west', 'East-West Line', 'smrt', /\b(?:east[\s\p{Dash}]+west(?:\s+line)?|ewl|green\s+line)\b|[东東]西[线線]/giu],
  ['circle', 'Circle Line', 'smrt', /\b(?:circle\s+line|ccl|yellow\s+line|orange\s+line)\b/gi],
  ['thomson-east-coast', 'Thomson-East Coast Line', 'smrt', /\b(?:thom(?:s|p)s?on[\s\p{Dash}]+east[\s\p{Dash}]+coast(?:\s+line)?|tel|brown\s+line)\b/giu],
  ['north-east', 'North East Line', 'sbs-transit', /\b(?:north[\s\p{Dash}]+east(?:\s+line)?|nel|purple\s+line)\b/giu],
  ['downtown', 'Downtown Line', 'sbs-transit', /\b(?:down\s?town\s+line|dtl|blue\s+line)\b|(?:[滨濱]海市[区區]|蓝|藍)[线線]/giu],
];

export function getMrtLine(id) {
  const line = LINES.find(([key]) => key === id);
  return line ? { id, label: line[1], operator: line[2] } : null;
}

export function getMrtOperator(id) {
  const operator = OPERATORS.find(([key]) => key === id);
  return operator ? { id, label: operator[1] } : null;
}

function locateMentions(text, directory) {
  return directory.flatMap((entry) =>
    [...text.matchAll(entry.at(-1))].map((match) => ({
      id: entry[0], label: entry[1], start: match.index,
      end: match.index + match[0].length,
    })),
  ).sort((left, right) => left.start - right.start);
}

export const findMrtLines = (text) => locateMentions(text, LINES);
export const findMrtOperators = (text) => locateMentions(text, OPERATORS);
