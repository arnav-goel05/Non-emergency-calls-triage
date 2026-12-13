import { findMrtLines, findMrtOperators } from './spf-mrt-directory.js';

// These rules run on source captions only. Keep offsets in the original UTF-16
// string so the evidence ledger can validate and highlight split captions.
export const mrtCorrection = /(?:记错|記錯|搞错|搞錯|说错|說錯|更正|其实|其實|不是|而是|不对|不對)/u;
const nonAssertion = /(?:如果|假如|假设|假設|例子|例如|听说|聽說|朋友|别人|別人|[他她你您]|是不是|吗|嗎|[?？])/u;
const tentative = /(?:可能|好像|也许|也許|不确定|不確定|还是|還是|或者|应该|應該|大概|吧|猜)/u;
const denied = /(?:不是|并非|並非|[没沒]|不在|不坐|不搭|别在|別在)/u;
const retraction = /(?:不对|不對|说错|說錯|记错|記錯|搞错|搞錯)/u;
const retracted = new RegExp(`^(?:[^，,。！？]*[，,])?我?${retraction.source}`, 'u');
// Keep the location tied to Bugis. A different stop (下一站, 市政厅站)
// or a different action (没在那边上车) leaves the original claim intact.
const stationReference = /(?:武吉士站?|[那这這](?:[里裡裏儿兒边邊]|一?[个個]?(?:[车車]|地[铁鐵])?站))/u;
const deniedAlighting = new RegExp(
  `(?:不是|并非|並非|[没沒]有?|不)在?${stationReference.source}?(?:下的?[车車]|出了?站)`, 'u');

// In topic-first replies the predicate may follow a pause. A denied
// alternative ("Downtown, not North South") refers to the next mention.
function deniedAfter(predicate) {
  // In unpunctuated captions 包没了 describes the bag. Keep checking the
  // rest of the clause for a separate denial of the journey.
  const journey = predicate.replace(/包[没沒]有?了/gu, '包');
  const negative = denied.exec(journey);
  if (!negative) return false;
  const object = journey.slice(negative.index + negative[0].length);
  return ![...findMrtLines(object), ...findMrtOperators(object)].some(({ start }) => start === 0);
}

// Only infer the caller as the subject of a travel predicate when the
// subject is omitted or first person. Names and kinship terms are open-ended.
function otherTraveller(clause) {
  const journey = clause.replace(/^(?:我)?(?:[记記搞说說][错錯]了?|更正一下)/u, '');
  const verb = /(?:乘坐|搭乘|坐|搭|乘|在|下[车車]|出站|[说說])/u.exec(journey);
  if (!verb) return false;
  const subject = journey.slice(0, verb.index).replace(tentative, '');
  return !/^(?:我[们們]?|是|的|就|才|也|都|还|還|刚才|剛才|刚刚|剛剛|当时|當時|今天|昨天|其实|其實|记得|記得|之前|原来|原來|刚|剛|当晚|當晚|那天|确定|確定)*$/u.test(subject);
}

// A provider may omit the stop before a separate question about the form.
// Keep the original evidence offsets and any uncertainty about the route.
export function mrtClaimTail(text, end) {
  const tail = text.slice(end).match(/^[^。！？.!?;；\n]*[?？]?/u)[0].replace(/\s/g, '');
  const enquiry = tail.search(/[，,](?:要|[应應][该該]|我[该該])?(?:找|[联聯]系)哪/u);
  if (enquiry >= 0) return tail.slice(0, enquiry);
  const form = tail.search(/(?:那[，,]?|[，,])填表/u);
  return form >= 0 && asksMandarinForm(tail.slice(form)) ? tail.slice(0, form) : tail;
}

// Keep genuine alternatives for the uncertainty field only.
export function mandarinClaim(text, { start, end }) {
  const before = text.slice(0, start).split(/[。！？.!?;；\n]/u).at(-1).replace(/\s/g, '');
  const after = mrtClaimTail(text, end);
  const sentence = before + text.slice(start, end) + after;
  if (!/\p{Script=Han}/u.test(sentence)) return 'asserted';
  // Pauses and 而是 can change polarity without changing who spoke or travelled.
  const clauses = before.split(/[，,]|而是/u);
  const prefix = clauses.at(-1);
  const predicate = after.replace(/^[，,]/u, '');
  const suffix = predicate.split(/[，,]|而是/u)[0];
  if (nonAssertion.test(sentence) || denied.test(prefix) || deniedAfter(suffix) || retracted.test(predicate) ||
      clauses.some(otherTraveller) || otherTraveller(suffix)) return 'excluded';
  return tentative.test(sentence) ? 'tentative' : 'asserted';
}

// Only ignore complete, independent journey statements. A line name
// anywhere in an unknown clause cannot rule out doubt about the theft.
export function qualifiedMandarinTheft(text, assertion) {
  return text.split(/[，,。！;；]/u).some(part => {
    const clause = part.trim();
    if (!clause || clause === assertion || /^我?忘了拿了?$/u.test(clause)) return false;
    const line = findMrtLines(clause)[0];
    return !line || line.end !== clause.length ||
      !/^我?(?:[应應][该該]|可能|好像|大概)?(?:是|坐的是|搭的是)?$/u.test(clause.slice(0, line.start));
  });
}

export const asksMandarinForm = text => /(?:表格?|申请|申請).*(?:什么|什麼|哪些|怎么|怎麼)|(?:什么|什麼|哪些|怎么|怎麼).*(?:表格?|填写|填寫)/u.test(text);

export function mandarinAlighting(text, answering) {
  const station = /武吉士(?:站)?/u.exec(text);
  if (!station) return;
  const span = { start: station.index, end: station.index + station[0].length };
  // Treat a pause before a predicate as part of the same claim, including
  // any denial or question that follows it. A bare reply must end here.
  const context = text.slice(0, span.end) + text.slice(span.end).replace(/^[\s，,。.!！;；]+/u, '，');
  // A separate guess about the train line does not qualify an explicit exit.
  const stationClaim = context.replace(/(下[车車])[，,](?=[^。！？]*[线線])/u, '$1。');
  if (mandarinClaim(stationClaim, span) !== 'asserted') return;
  const before = text.slice(0, station.index).replace(/\s/g, '');
  const after = context.slice(span.end).replace(/\s/g, '');
  // A caller can describe the loss before taking back the station. Only
  // count later negatives that actually deny getting off or leaving the station.
  if (retraction.test(after) || deniedAlighting.test(after)) return;
  const predicate = after.replace(/^[，,]?我?(?:在那[里裡儿兒])?/u, '');
  const explicit = /^(?:下[车車]|下的[车車]|出了?站)/u.test(predicate) ||
    /下[车車]的?(?:[车車]?站)?是$/u.test(before);
  const reply = answering && /(?:^|[，,。])(?:嗯|是|在|我在)?$/u.test(before) && /^，?$/u.test(after);
  if (explicit || reply) return { value: 'Bugis', ...span };
}

export const mandarinReferral = '是滨海市区线。请向新捷运失物招领处报失，说明物品特征、最后见到的时间和地点。我没联系任何人，也没提交报告。';
export const mandarinQuestions = {
  'clarify-theft': '您有理由怀疑物品被偷了吗？',
  'clarify-operator': '您能确认乘坐的是哪条地铁线，或是哪家公司运营的吗？',
};
export const mandarinStation = '您在哪一站下车？';
export function mandarinForm(station) {
  return '请填遗失日期、时间、地点或路线，描述物品特征。' +
    (station === 'Bugis' ? '可注明您在武吉士站下车。' : '');
}
