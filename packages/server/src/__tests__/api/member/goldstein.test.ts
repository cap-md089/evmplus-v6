import {
	getAirSortiePoints,
	getRecordDate,
	isQualifyingEmergencyServicesTask,
} from '../../../api/member/goldsteinRules';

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

	it('scores air sorties by reported hours and mission symbol', () => {
		expect(getAirSortiePoints(1.4, 'A5')).toEqual(1.4);
		expect(getAirSortiePoints(2, 'A1')).toEqual(3);
		expect(getAirSortiePoints(2, 'c99')).toEqual(3);
		expect(getAirSortiePoints(-1, 'A1')).toEqual(0);
	});

	it('recognizes completed or renewed ES specialty tasks conservatively', () => {
		expect(
			isQualifyingEmergencyServicesTask(
				'Aircrew ES Specialty',
				'Completion of the Mission Pilot specialty qualification',
			),
		).toBe(true);
		expect(
			isQualifyingEmergencyServicesTask(
				'Ground Team Emergency Services Specialty',
				'Renewal of the ground team qualification',
			),
		).toBe(true);
		expect(
			isQualifyingEmergencyServicesTask(
				'Aircrew training',
				'Attend mission pilot refresher training',
			),
		).toBe(false);
	});
});
