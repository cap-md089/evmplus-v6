#!/usr/local/bin/node --no-warnings
/**
 * Copyright (C) 2026 Glenn Rioux
 *
 * This file is part of Event Manager.
 *
 * Event Manager is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 2 of the License, or
 * (at your option) any later version.
 *
 * Run from the repository root:
 *   docker compose -f docker-compose.dev.yml run --rm \
 *     -v "$PWD/imports:/imports:ro" util-cli \
 *     node /usr/evm-plus/packages/util-cli/dist/importGoldsteinAirSorties.js \
 *     /imports/first.xlsx /imports/second.xlsx
 */

import { createHash } from 'crypto';
import * as fs from 'fs';
import { basename, isAbsolute } from 'path';
import { getSession } from '@mysql/xdevapi';
import { conf } from 'server-common';
import * as XLSX from 'xlsx';

interface RawAirSortieRow {
	[column: string]: string | number | Date | null | undefined;
}

interface AirSortie {
	importID: string;
	pilotCAPID: number;
	pilotName: string;
	missionDate: string | null;
	missionSymbol: string;
	sortieDate: string;
	tailNumber: string;
	aircraftType: string;
	missionAndSortieNumber: string;
	depart: string;
	arrive: string;
	missionArea: string;
	hours: number;
	sortieType: string;
	flightReleaseOfficer: string;
	objective: string;
	sourceFile: string;
	sourceSheet: string;
	sourceRow: number;
}

const requiredHeaders = [
	'Pilot',
	'SortieDate',
	'Hours',
	'MissionSymbol',
	'MissionAndSortieNumber',
];

const createTableSQL = (schemaName: string): string => `
CREATE TABLE IF NOT EXISTS \`${schemaName.replace(/`/g, '``')}\`.\`GoldsteinAirSorties\` (
	\`importID\` char(64) NOT NULL,
	\`pilotCAPID\` int NOT NULL,
	\`pilotName\` varchar(255) NOT NULL,
	\`missionDate\` date DEFAULT NULL,
	\`missionSymbol\` varchar(16) NOT NULL DEFAULT '',
	\`sortieDate\` datetime NOT NULL,
	\`tailNumber\` varchar(32) NOT NULL DEFAULT '',
	\`aircraftType\` varchar(64) NOT NULL DEFAULT '',
	\`missionAndSortieNumber\` varchar(128) NOT NULL DEFAULT '',
	\`depart\` varchar(64) NOT NULL DEFAULT '',
	\`arrive\` varchar(64) NOT NULL DEFAULT '',
	\`missionArea\` varchar(255) NOT NULL DEFAULT '',
	\`hours\` decimal(8,2) NOT NULL,
	\`sortieType\` varchar(64) NOT NULL DEFAULT '',
	\`flightReleaseOfficer\` varchar(255) NOT NULL DEFAULT '',
	\`objective\` text,
	\`sourceFile\` varchar(255) NOT NULL,
	\`sourceSheet\` varchar(255) NOT NULL,
	\`sourceRow\` int NOT NULL,
	\`importedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP
		ON UPDATE CURRENT_TIMESTAMP,
	PRIMARY KEY (\`importID\`),
	KEY \`pilotCAPID_sortieDate\` (\`pilotCAPID\`, \`sortieDate\`),
	KEY \`missionAndSortieNumber\` (\`missionAndSortieNumber\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`;

const upsertSQL = (schemaName: string): string => `
INSERT INTO \`${schemaName.replace(/`/g, '``')}\`.\`GoldsteinAirSorties\` (
	importID, pilotCAPID, pilotName, missionDate, missionSymbol, sortieDate,
	tailNumber, aircraftType, missionAndSortieNumber, depart, arrive,
	missionArea, hours, sortieType, flightReleaseOfficer, objective,
	sourceFile, sourceSheet, sourceRow
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON DUPLICATE KEY UPDATE
	pilotCAPID = VALUES(pilotCAPID),
	pilotName = VALUES(pilotName),
	missionDate = VALUES(missionDate),
	missionSymbol = VALUES(missionSymbol),
	sortieDate = VALUES(sortieDate),
	tailNumber = VALUES(tailNumber),
	aircraftType = VALUES(aircraftType),
	missionAndSortieNumber = VALUES(missionAndSortieNumber),
	depart = VALUES(depart),
	arrive = VALUES(arrive),
	missionArea = VALUES(missionArea),
	hours = VALUES(hours),
	sortieType = VALUES(sortieType),
	flightReleaseOfficer = VALUES(flightReleaseOfficer),
	objective = VALUES(objective),
	sourceFile = VALUES(sourceFile),
	sourceSheet = VALUES(sourceSheet),
	sourceRow = VALUES(sourceRow)`;

const cleanString = (value: unknown): string =>
	value === null || value === undefined ? '' : String(value).trim();

const rowValue = (
	row: RawAirSortieRow,
	header: string,
): string | number | Date | null | undefined => {
	const matchingKey = Object.keys(row).find(
		key => key.trim().toLowerCase() === header.trim().toLowerCase(),
	);
	return matchingKey === undefined ? undefined : row[matchingKey];
};

const parseNumber = (value: unknown): number => {
	const parsed = typeof value === 'number' ? value : parseFloat(cleanString(value));
	return Number.isFinite(parsed) ? parsed : NaN;
};

const pad = (value: number): string => value.toString().padStart(2, '0');

const parseSpreadsheetDate = (value: unknown): string | null => {
	if (value instanceof Date) {
		return Number.isNaN(value.getTime())
			? null
			: `${value.getUTCFullYear()}-${pad(value.getUTCMonth() + 1)}-${pad(
					value.getUTCDate(),
			  )} ${pad(value.getUTCHours())}:${pad(value.getUTCMinutes())}:${pad(
					value.getUTCSeconds(),
			  )}`;
	}

	if (typeof value === 'number') {
		const parts = XLSX.SSF.parse_date_code(value) as {
			y: number;
			m: number;
			d: number;
			H: number;
			M: number;
			S: number;
		};
		return `${parts.y}-${pad(parts.m)}-${pad(parts.d)} ${pad(parts.H)}:${pad(
			parts.M,
		)}:${pad(Math.floor(parts.S))}`;
	}

	const dateText = cleanString(value);
	const match = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(
		dateText,
	);
	return match
		? `${match[1]}-${match[2]}-${match[3]} ${match[4] || '00'}:${match[5] || '00'}:${
				match[6] || '00'
		  }`
		: null;
};

const extractPilotCAPID = (pilot: string): number => {
	const match = /\((\d{5,8})(?:\s+[^)]+)?\)/.exec(pilot);
	return match ? parseInt(match[1], 10) : NaN;
};

const importKey = (
	pilotCAPID: number,
	sortieDate: string,
	tailNumber: string,
	missionAndSortieNumber: string,
	missionSymbol: string,
): string =>
	createHash('sha256')
		.update(
			[pilotCAPID, sortieDate, tailNumber, missionAndSortieNumber, missionSymbol]
				.map(value => String(value).trim().toUpperCase())
				.join('|'),
		)
		.digest('hex');

const parseRows = (filePath: string): { sorties: AirSortie[]; skipped: number } => {
	const workbook = XLSX.readFile(filePath, { cellDates: true });
	const sorties: AirSortie[] = [];
	let skipped = 0;

	workbook.SheetNames.forEach(sheetName => {
		const rows = XLSX.utils.sheet_to_json<RawAirSortieRow>(workbook.Sheets[sheetName], {
			raw: true,
			defval: '',
		});

		const headerRow = rows[0] ?? {};
		const actualHeaders = Object.keys(headerRow);
		if (
			!rows.length ||
			!requiredHeaders.every(header =>
				actualHeaders.some(
					actual => actual.trim().toLowerCase() === header.trim().toLowerCase(),
				),
			)
		) {
			console.warn(`Skipping ${basename(filePath)}:${sheetName}; required headers not found.`);
			return;
		}

		rows.forEach((row, index) => {
			const pilotName = cleanString(rowValue(row, 'Pilot'));
			const pilotCAPID = extractPilotCAPID(pilotName);
			const sortieDate = parseSpreadsheetDate(rowValue(row, 'SortieDate'));
			const hours = parseNumber(rowValue(row, 'Hours'));
			if (
				!Number.isInteger(pilotCAPID) ||
				pilotCAPID <= 0 ||
				!sortieDate ||
				!Number.isFinite(hours) ||
				hours < 0
			) {
				skipped++;
				return;
			}

			const missionSymbol = cleanString(rowValue(row, 'MissionSymbol')).toUpperCase();
			const tailNumber = cleanString(rowValue(row, 'TailNumber')).toUpperCase();
			const missionAndSortieNumber = cleanString(
				rowValue(row, 'MissionAndSortieNumber'),
			);
			const missionDate = parseSpreadsheetDate(rowValue(row, 'MissionDate'));
			sorties.push({
				importID: importKey(
					pilotCAPID,
					sortieDate,
					tailNumber,
					missionAndSortieNumber,
					missionSymbol,
				),
				pilotCAPID,
				pilotName,
				missionDate: missionDate?.substring(0, 10) ?? null,
				missionSymbol,
				sortieDate,
				tailNumber,
				aircraftType: cleanString(rowValue(row, 'AircraftType')),
				missionAndSortieNumber,
				depart: cleanString(rowValue(row, 'Depart')),
				arrive: cleanString(rowValue(row, 'Arrive')),
				missionArea: cleanString(rowValue(row, 'MissionArea')),
				hours,
				sortieType: cleanString(rowValue(row, 'SortieType')),
				flightReleaseOfficer: cleanString(rowValue(row, 'FlightReleaseOfficer')),
				objective: cleanString(rowValue(row, 'Objective')),
				sourceFile: basename(filePath),
				sourceSheet: sheetName,
				sourceRow: index + 2,
			});
		});
	});

	return { sorties, skipped };
};

const filePaths = process.argv.slice(2);
if (!filePaths.length) {
	console.error('Error! Provide one or more absolute XLSX file paths.');
	process.exit(2);
}

for (const filePath of filePaths) {
	if (!isAbsolute(filePath)) {
		console.error(`Error! XLSX path is not absolute: ${filePath}`);
		process.exit(3);
	}
	if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
		console.error(`Error! XLSX file does not exist: ${filePath}`);
		process.exit(4);
	}
}

process.on('unhandledRejection', error => {
	throw error;
});

void (async () => {
	const cliConfig = await conf.getCLIConfiguration();
	const session = await getSession({
		host: cliConfig.DB_HOST,
		password: cliConfig.DB_PASSWORD,
		port: cliConfig.DB_PORT,
		user: cliConfig.DB_USER,
	});

	let transactionStarted = false;
	try {
		await session.sql(createTableSQL(cliConfig.DB_SCHEMA)).execute();
		const allSorties = filePaths.reduce<AirSortie[]>((result, filePath) => {
			const parsed = parseRows(filePath);
			console.log(
				`${basename(filePath)}: recognized ${parsed.sorties.length} sortie rows; skipped ${
					parsed.skipped
				}.`,
			);
			return [...result, ...parsed.sorties];
		}, []);

		await session.startTransaction();
		transactionStarted = true;
		for (const sortie of allSorties) {
			await session
				.sql(upsertSQL(cliConfig.DB_SCHEMA))
				.bind([
					sortie.importID,
					sortie.pilotCAPID,
					sortie.pilotName,
					sortie.missionDate,
					sortie.missionSymbol,
					sortie.sortieDate,
					sortie.tailNumber,
					sortie.aircraftType,
					sortie.missionAndSortieNumber,
					sortie.depart,
					sortie.arrive,
					sortie.missionArea,
					sortie.hours,
					sortie.sortieType,
					sortie.flightReleaseOfficer,
					sortie.objective,
					sortie.sourceFile,
					sortie.sourceSheet,
					sortie.sourceRow,
				])
				.execute();
		}
		await session.commit();
		transactionStarted = false;
		console.log(`Import complete. Upserted ${allSorties.length} sortie rows.`);
	} catch (error) {
		if (transactionStarted) {
			try {
				await session.rollback();
			} catch (rollbackError) {
				console.error('Could not roll back Goldstein air-sortie import.', rollbackError);
			}
		}
		throw error;
	} finally {
		await session.close();
	}
})();
