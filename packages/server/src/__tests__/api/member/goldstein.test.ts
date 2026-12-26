import { getRecordDate } from '../../../api/member/goldstein';

describe('Goldstein report date handling', () => {
	it('parses CAPWATCH ISO dates', () => {
		expect(getRecordDate('2026-05-02T00:00:00.000Z')?.toISOString()).toEqual(
			'2026-05-02T00:00:00.000Z',
		);
	});

	it('parses epoch milliseconds and Excel serial dates', () => {
		expect(getRecordDate(Date.UTC(2026, 4, 2))?.getUTCFullYear()).toEqual(2026);
		expect(getRecordDate(46144)?.toISOString()).toEqual('2026-05-02T00:00:00.000Z');
	});

	it('rejects empty and placeholder dates', () => {
		expect(getRecordDate('0001-01-01')).toBeNull();
		expect(getRecordDate('')).toBeNull();
		expect(getRecordDate(0)).toBeNull();
	});
});
