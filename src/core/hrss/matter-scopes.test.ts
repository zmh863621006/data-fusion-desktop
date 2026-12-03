import { expect, it } from 'vitest';
import catalog from '../../plugins/guangdong-hrss/matter-catalog.json';
import { getHrssCollectionMode, hrssBaseMatterId, HRSS_SYSTEM_ID, isHrssHumanResourcesMatter, isHrssStreetMatter } from './matter-scopes';

it('separates eighteen unchanged list ids from twenty-two independent handling ids', () => {
  expect(HRSS_SYSTEM_ID).toBe('guangdong-hrss');
  const human = catalog.filter(matter => isHrssHumanResourcesMatter(matter.id));
  const street = catalog.filter(matter => isHrssStreetMatter(matter.id));
  expect(human).toHaveLength(18); expect(street).toHaveLength(22);
  expect(new Set(catalog.map(matter => matter.id)).size).toBe(40);
  expect(human.every(matter => getHrssCollectionMode(matter.id) === 'list')).toBe(true);
  expect(street.every(matter => getHrssCollectionMode(matter.id) === 'handling')).toBe(true);
  for (const matter of human) {
    expect(hrssBaseMatterId(matter.id)).toBe(matter.id);
    expect(isHrssStreetMatter(matter.id)).toBe(false);
    expect(isHrssStreetMatter('street-' + matter.id)).toBe(true);
    expect(hrssBaseMatterId('street-' + matter.id)).toBe(matter.id);
  }
});

it('keeps old street ids intact and does not classify or strip unknown ids', () => {
  expect(hrssBaseMatterId('startup-training')).toBe('startup-training');
  expect(isHrssStreetMatter('startup-training')).toBe(true);
  expect(isHrssHumanResourcesMatter('startup-training')).toBe(false);
  expect(getHrssCollectionMode('street-unknown')).toBeUndefined();
  expect(hrssBaseMatterId('street-unknown')).toBe('street-unknown');
  expect(isHrssStreetMatter('street-unknown')).toBe(false);
});
