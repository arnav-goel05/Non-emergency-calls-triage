import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createEvidenceLedger } from '../server/spf-evidence.js';
import { applyLostPropertyProposal as apply, captureLostItem } from '../server/spf-lost-property.js';
import { mandarinForm, mandarinReferral } from '../server/spf-mrt-mandarin.js';

test('Mandarin SBS guidance retains the report details and limits Bugis to confirmed alighting', () => {
  assert.match(mandarinReferral, /滨海市区线.*新捷运失物招领处.*物品特征.*最后见到的时间和地点/);
  assert.match(mandarinReferral, /没联系任何人.*没提交报告/);
  assert.match(mandarinForm(), /遗失日期、时间、地点或路线.*物品特征/);
  assert.doesNotMatch(mandarinForm(), /武吉士/);
  assert.equal(mandarinForm('City Hall'), mandarinForm());
  assert.equal(mandarinForm('Bugis'), mandarinForm() + '可注明您在武吉士站下车。');
});

function setup(text) {
  const ledger = createEvidenceLedger();
  ledger.appendFragment({ eventId: 'previous', speaker: 'caller', text: 'North South Line', offsetMs: 0 });
  assert.ok(apply(ledger, { field: 'mrtLine', value: 'north-south', quote: 'North South Line' }).ok);
  ledger.appendFragment({ eventId: 'reply', speaker: 'caller', text, offsetMs: 100 });
  return ledger;
}

test('Mandarin denials, hearsay and guesses cannot establish a route from a narrow quote', () => {
  for (const text of ['我没有坐滨海市区线。', '他坐的是滨海市区线。', '我应该是坐滨海市区线吧。',
    '我记错了，滨海市区线我没坐过。', '我记错了，滨海市区线不是我坐的。', '滨海市区线，我从来没搭过。',
    '妈妈说，是滨海市区线。', '我记错了，妈妈坐的不是南北线，是滨海市区线。',
    '妈妈说是滨海市区线。', '妈妈坐的是滨海市区线。', '我同事搭的是滨海市区线。', '小明乘坐的是滨海市区线。', '滨海市区线是妈妈坐的。',
    '滨海市区线，是小明坐的。', '妈妈坐的不是南北线而是滨海市区线。',
    '是滨海市区线吗，那填表的时候要写什么?', '我可能坐的是滨海市区线那填表的时候要写什么？',
    '我不是坐的滨海市区线。', '她搭的是滨海市区线。', '我没搭滨海市区线。']) {
    const ledger = setup(text);
    assert.equal(apply(ledger, { field: 'mrtLine', value: 'downtown', quote: '滨海市区线', correction: true }).ok, false, text);
    assert.equal(ledger.get('mrtLine').value, 'north-south');
  }
});

test('only the caller’s own alternatives create route uncertainty', () => {
  for (const text of ['朋友说是滨海市区线或者南北线。', '如果是滨海市区线或者南北线怎么办？']) {
    const ledger = setup(text);
    for (const field of ['mrtRouteUncertainty', 'mrtRouteUnable']) {
      for (const quote of [text, '滨海市区线或者南北线']) {
        assert.equal(apply(ledger, { field, value: 'unknown', quote }, { questionRoute: 'clarify-operator' }).ok, false, text);
      }
    }
    assert.equal(ledger.snapshot().routingRevision, 1);
  }
  const quote = '我可能坐了滨海市区线或者南北线。';
  assert.equal(apply(setup(quote), { field: 'mrtRouteUncertainty', value: 'unknown', quote }).fact.status, 'uncertain');
});

test('Mandarin corrections retain only the current line, even before an unrelated question', () => {
  for (const text of ['我说错了，是滨海市区线。', '南北线，说错了，滨海市区线。',
    '我说错了，不是南北线而是滨海市区线。', '我搭的并非南北线而是滨海市区线。', '是滨海市区线，不是南北线。',
    '我记错了我刚才坐的是滨海市区线。', '我记错了，我坐的是滨海市区线，不是南北线。那填表的时候要写什么?',
    '我记错了，是滨海市区线，不是南北线，那填表的时候要写什么?',
    '我记错了，我坐的是滨海市区线。那填表的时候要写什么？', '我坐的不是南北线，是滨海市区线。']) {
    const ledger = setup(text);
    const route = apply(ledger, { field: 'mrtLine', value: 'downtown', quote: '滨海市区线', correction: true });
    assert.equal(route.fact?.status, 'confirmed', text);
    assert.equal(route.fact.evidence[0].text, '滨海市区线');
    assert.equal(apply(ledger, { field: 'mrtRouteUncertainty', value: 'unknown', quote: text }).fact?.value, 'resolved', text);
  }
});

test('Bugis alighting needs an affirmative, unretracted statement', () => {
  for (const text of ['武吉士站，我在那里上车。', '武吉士站，我在那里转车。',
    '妈妈说，是武吉士站。', '武吉士站，我没在那里下车。', '妈妈在武吉士站下车。',
    '我没有在武吉士站下车。', '我在武吉士站下车，不对，是在别的站下车。', '他在武吉士站下车。']) {
    assert.equal(apply(setup(text), { field: 'mrtAlightingStation', value: 'Bugis', quote: '武吉士站' },
      { questionRoute: 'form-station' }).ok, false, text);
  }
  for (const text of ['我在武吉士站下车。那填表的时候要写什么？', '武吉士站，我在那里下车。']) {
    assert.ok(apply(setup(text), { field: 'mrtAlightingStation', value: 'Bugis', quote: '武吉士站' }).ok, text);
  }
});

test('a missing bag does not negate alighting, but a denied journey still does', () => {
  const station = text => apply(setup(text), { field: 'mrtAlightingStation', value: 'Bugis', quote: '武吉士站' },
    { questionRoute: 'form-station' });
  for (const text of ['武吉士站。出了站，我才发现背包不见了。', '武吉士站,出了站我才发现背包没了',
    '我在武吉士站下车才发现我的包没了。', '武吉士站，出站後才發現背包沒有了。',
    '武吉士站，出了站，我才发现背包没了，我没联系任何人。']) {
    const result = station(text);
    assert.equal(result.fact?.status, 'confirmed', text);
    assert.equal(result.fact.evidence[0].text, '武吉士站');
  }
  for (const text of ['武吉士站，我没出站就发现背包没了。', '我没在武吉士站下车就发现包没了。',
    '武吉士站，出了站我才发现背包没了，不对，我记错了。', '武吉士站，出了站才发现背包没了我并非在那里下车。',
    '武吉士站，出了站，我才发现背包没了，我不是在那里下车。',
    '武吉士站。出了站，我才发现背包没了。不对，我记错了。', '武吉士站出了站我才发现背包没了我记错了',
    '武吉士站，出了站，我才发现背包没了。其實我並非在那裡下車。',
    '武吉士站，出了站，我才发现背包没了，我没有在武吉士站下车。']) {
    assert.equal(station(text).ok, false, text);
  }
});

test('a later denial only retracts Bugis when it denies alighting or exiting at that location', () => {
  const station = ending => apply(setup('武吉士站，出了站，我才发现背包没了。' + ending),
    { field: 'mrtAlightingStation', value: 'Bugis', quote: '武吉士站' }, { questionRoute: 'form-station' });
  for (const ending of ['其实我没有在那一站下车。', '我没在那站下车。', '其实我不是在那边下车的。',
    '其實我並非在那個車站下車。', '我沒在這邊出站。', '我没有在那个地铁站下车。']) {
    assert.equal(station(ending).ok, false, ending);
  }
  for (const ending of ['我没在那一站找到包。', '其实我不是在那边上车的。', '我没在下一站下车。',
    '我没有在市政厅站下车。', '我没在那边联系下车的朋友。']) {
    assert.equal(station(ending).fact?.status, 'confirmed', ending);
  }
});

test('an explicit backpack description refines a generic bag without changing routing', () => {
  const ledger = createEvidenceLedger();
  function capture(eventId, text, offsetMs) {
    ledger.appendFragment({ eventId, speaker: 'caller', text, offsetMs });
    captureLostItem(ledger, text, (start, end) => [{ eventId, start, end }]);
  }
  capture('opening', 'I think I left my bag on the MRT.', 0);
  capture('reply', "No, I don't think anyone took it. It's a grey backpack.", 100);
  assert.equal(ledger.get('lostItem').value, 'grey backpack');
  assert.equal(ledger.get('lostItem').evidence[0].text, 'grey backpack');
  assert.equal(ledger.snapshot().routingRevision, 0);
});

test('a later denied repetition cannot be used as the evidence for an earlier assertion', () => {
  const name = '滨海市区线';
  const text = '我坐的是滨海市区线。他没有坐滨海市区线。';
  const ledger = setup(text);
  const route = start => apply(ledger, { field: 'mrtLine', value: 'downtown',
    evidence: [{ eventId: 'reply', start, end: start + name.length }] });
  assert.equal(route(text.lastIndexOf(name)).ok, false);
  assert.equal(route(text.indexOf(name)).ok, true);
});
