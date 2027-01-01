/**
 * Copyright (C) 2026 Glenn Rioux
 *
 * This file is part of Event Manager.
 */

const enhancedMissionSymbols = new Set([
	'A1',
	'A2',
	'A3',
	'A4',
	'A18',
	'A80',
	'A85',
	'A96',
	'A97',
	'A99',
	'B3',
	'B10',
	'B11',
	'B13',
	'B14',
	'B21',
	'B85',
	'B86',
	'B87',
	'B88',
	'B99',
	'C14',
	'C21',
	'C88',
	'C99',
]);

export const getRecordDate = (value: unknown): Date | null => {
	if (value instanceof Date) {
		return isNaN(value.getTime()) ? null : value;
	}

	if (typeof value === 'number') {
		const milliseconds =
			value > 100000000000
				? value
				: value > 10000
				? (value - 25569) * 24 * 60 * 60 * 1000
				: NaN;
		const numericDate = new Date(milliseconds);
		return isNaN(numericDate.getTime()) ? null : numericDate;
	}

	if (typeof value !== 'string' || value.trim() === '' || value === '0001-01-01') {
		return null;
	}

	const parsedDate = /^\d{10,}$/.test(value) ? new Date(parseInt(value, 10)) : new Date(value);
	return isNaN(parsedDate.getTime()) ? null : parsedDate;
};

const roundPoints = (value: number): number => Math.round(value * 100) / 100;

export const getAirSortiePoints = (hours: number, missionSymbol: string): number =>
	roundPoints(
		Number.isFinite(hours) && hours > 0
			? hours * (enhancedMissionSymbols.has(missionSymbol.trim().toUpperCase()) ? 1.5 : 1)
			: 0,
	);

export const isQualifyingEmergencyServicesTask = (
	taskName: string,
	description: string,
): boolean => {
	const taskText = `${taskName} ${description}`;
	return (
		/\b(?:aircrew|ground team|base staff)\b/i.test(taskText) &&
		/\b(?:ES|emergency services)\b/i.test(taskText) &&
		/\b(?:specialty|qualification)\b/i.test(taskText) &&
		/\b(?:complet(?:e|ed|ion)|renew(?:al|ed)?)\b/i.test(taskText)
	);
};
