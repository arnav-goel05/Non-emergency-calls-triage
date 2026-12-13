// These rules run on source captions only. Keep offsets in the original UTF-16
// string so the evidence ledger can validate and highlight split captions.
export const mrtCorrection = /(?:记错|記錯|搞错|搞錯|说错|說錯|更正|其实|其實|不是|不对|不對)/u;
const nonAssertion = /(?:如果|假如|假设|假設|例子|例如|听说|聽說|朋友|别人|別人|[他她你您]|是不是|吗|嗎|[?？])/u;
const tentative = /(?:可能|好像|也许|也許|不确定|不確定|还是|還是|或者|应该|應該|大概|吧|猜)/u;
const denied = /(?:不是|并非|並非|[没沒]|不在|不坐|不搭|别在|別在)/u;
const retracted = /^(?:[^，,。！？]*[，,]\s*)?(?:我)?(?:不对|不對|说错|說錯|记错|記錯|搞错|搞錯)/u;

// A question in a subsequent sentence must not disqualify the correction.
// Keep genuine alternatives for the uncertainty field only.
export function mandarinClaim(text, { start, end }) {
  const before = text.slice(0, start).split(/[。！？.!?;；\n]/u).at(-1).replace(/\s/g, '');
  const after = text.slice(end).match(/^[^。！？.!?;；\n]*[?？]?/u)[0].replace(/\s/g, '');
  const sentence = before + text.slice(start, end) + after;
  if (!/\p{Script=Han}/u.test(sentence)) return 'asserted';
  if (nonAssertion.test(sentence) || denied.test(before.split(/[，,]/u).at(-1)) || retracted.test(after)) return 'excluded';
  return tentative.test(sentence) ? 'tentative' : 'asserted';
}

export const asksMandarinForm = text => /(?:表格?|申请|申請).*(?:什么|什麼|哪些|怎么|怎麼)|(?:什么|什麼|哪些|怎么|怎麼).*(?:表格?|填写|填寫)/u.test(text);

export function mandarinAlighting(text, answering) {
  const station = /武吉士(?:站)?/u.exec(text);
  if (!station) return;
  const span = { start: station.index, end: station.index + station[0].length };
  if (mandarinClaim(text, span) !== 'asserted') return;
  const before = text.slice(0, station.index).replace(/\s/g, '');
  const after = text.slice(station.index + station[0].length).replace(/\s/g, '');
  const explicit = /^(?:下车|下車|下的车|下的車|出站)/u.test(after) || /下[车車](?:的)?(?:站|车站|車站)?是$/u.test(before);
  const reply = answering && /(?:^|[，,。])(?:嗯|是|在|我在)?$/u.test(before) && /^(?:[。,.，！!]|$)/u.test(after);
  if (explicit || reply) return { value: 'Bugis', ...span };
}

export const mandarinReferral = '好的，是滨海市区线。请联系新捷运的失物招领处，说明您最后一次见到物品的时间和地点，并描述物品的特征。我还没有联系任何人，也没有提交报告。';
export const mandarinStation = '您在哪一站下车？';
export function mandarinForm(station) {
  return '请填写遗失日期、时间、地点或乘坐的路线，并描述物品的特征。' +
    (station === 'Bugis' ? '也可以注明您是在武吉士站下车的。' : '');
}
