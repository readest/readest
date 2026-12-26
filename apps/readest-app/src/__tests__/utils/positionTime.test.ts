// @vitest-environment node
import { describe, expect, test } from 'vitest';
import { getPositionTime, isStillOnPage } from '@/utils/positionTime';

const page = 'epubcfi(/6/8!/4,/20/1:247,/30/1:323)';

describe('isStillOnPage', () => {
  test.each([
    ['the same page', page, true],
    ['a smaller font: the page ends later', 'epubcfi(/6/8!/4,/20/1:247,/40/1:10)', true],
    ['a larger font: the page starts earlier', 'epubcfi(/6/8!/4,/18/1:0,/24/1:50)', true],
    ['the next page', 'epubcfi(/6/8!/4,/30/1:323,/44/1:12)', false],
    ['the previous page', 'epubcfi(/6/8!/4,/10/1:0,/20/1:247)', false],
    ['a page of another chapter', 'epubcfi(/6/10!/4,/2/1:0,/8/1:90)', false],
  ])('%s', (_name, now, expected) => {
    expect(isStillOnPage(page, now)).toBe(expected);
  });

  test('pages of a PDF or comic, which have no range', () => {
    expect(isStillOnPage('epubcfi(/6/8)', 'epubcfi(/6/8)')).toBe(true);
    expect(isStillOnPage('epubcfi(/6/8)', 'epubcfi(/6/10)')).toBe(false);
    expect(isStillOnPage('epubcfi(/6/8)', 'epubcfi(/6/6)')).toBe(false);
  });
});

test('getPositionTime only answers for the page that was stamped', () => {
  const positionTime = { location: page, at: 5 };
  expect(getPositionTime({ location: page, positionTime })).toBe(5);
  expect(getPositionTime({ location: 'epubcfi(/6/10!/4/2)', positionTime })).toBeUndefined();
  expect(getPositionTime({ location: page })).toBeUndefined();
  expect(getPositionTime(null)).toBeUndefined();
});
