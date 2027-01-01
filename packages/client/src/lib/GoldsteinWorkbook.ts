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
 * Event Manager is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with Event Manager. If not, see <http://www.gnu.org/licenses/>.
 */

import { api } from 'common-lib';
import { strFromU8, strToU8, unzipSync, zipSync, Zippable } from 'fflate';

const DAY_MILLISECONDS = 24 * 60 * 60 * 1000;
const EXCEL_EPOCH = Date.UTC(1899, 11, 30);
const SPREADSHEET_NAMESPACE =
	'http://schemas.openxmlformats.org/spreadsheetml/2006/main';

const sheetPaths: { [sheet: string]: string } = {
	'Point Totals': 'xl/worksheets/sheet2.xml',
	ES: 'xl/worksheets/sheet3.xml',
	PA: 'xl/worksheets/sheet4.xml',
	PD: 'xl/worksheets/sheet5.xml',
	LDTA: 'xl/worksheets/sheet6.xml',
	Staff: 'xl/worksheets/sheet7.xml',
	Meetings: 'xl/worksheets/sheet8.xml',
	Comms: 'xl/worksheets/sheet9.xml',
	'Collateral Duty': 'xl/worksheets/sheet10.xml',
};

const excelDate = (date: string): number =>
	(Date.parse(`${date}T00:00:00Z`) - EXCEL_EPOCH) / DAY_MILLISECONDS;

const cleanFilenamePart = (value: string): string =>
	value
		.trim()
		.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
		.replace(/\s+/g, '-')
		.replace(/-+/g, '-')
		.replace(/^-|-$/g, '');

export const getGoldsteinWorkbookFilename = (
	member: api.member.goldstein.GoldsteinReport['member'],
	year: number,
): string =>
	`${cleanFilenamePart(member.nameLast)}-${cleanFilenamePart(
		member.nameFirst,
	)}-${year}-Workbook-${member.capid.toString().padStart(6, '0')}.xlsx`;

const parseWorksheet = (worksheet: Uint8Array): Document =>
	new DOMParser().parseFromString(strFromU8(worksheet), 'application/xml');

const serializeWorksheet = (document: Document): Uint8Array =>
	strToU8(new XMLSerializer().serializeToString(document));

const rowNumber = (address: string): number =>
	parseInt(/\d+$/.exec(address)?.[0] ?? '0', 10);

const columnName = (address: string): string => /^[A-Z]+/.exec(address)?.[0] ?? '';

const columnNumber = (column: string): number =>
	column
		.split('')
		.reduce((total, character) => total * 26 + character.charCodeAt(0) - 64, 0);

const findElement = <T extends Element>(
	parent: Element | Document,
	tag: string,
	predicate: (element: T) => boolean,
): T | undefined =>
	Array.from(parent.getElementsByTagName(tag))
		.map(element => element as T)
		.find(predicate);

const createRow = (document: Document, sheetData: Element, address: string): Element => {
	const targetRowNumber = rowNumber(address);
	const row = document.createElementNS(SPREADSHEET_NAMESPACE, 'row');
	row.setAttribute('r', targetRowNumber.toString());

	const nextRow = Array.from(sheetData.getElementsByTagName('row')).find(
		existingRow => parseInt(existingRow.getAttribute('r') ?? '0', 10) > targetRowNumber,
	);
	sheetData.insertBefore(row, nextRow ?? null);
	return row;
};

const ensureCell = (
	document: Document,
	address: string,
	styleSourceAddress?: string,
): Element => {
	const sheetData = document.getElementsByTagName('sheetData')[0];
	const targetRowNumber = rowNumber(address);
	const row =
		findElement<Element>(
			document,
			'row',
			element => parseInt(element.getAttribute('r') ?? '0', 10) === targetRowNumber,
		) ?? createRow(document, sheetData, address);
	const existing = findElement<Element>(
		row,
		'c',
		element => element.getAttribute('r') === address,
	);
	if (existing) {
		return existing;
	}

	const cell = document.createElementNS(SPREADSHEET_NAMESPACE, 'c');
	cell.setAttribute('r', address);
	if (styleSourceAddress) {
		const styleSource = findElement<Element>(
			document,
			'c',
			element => element.getAttribute('r') === styleSourceAddress,
		);
		const style = styleSource?.getAttribute('s');
		if (style) {
			cell.setAttribute('s', style);
		}
	}
	row.appendChild(cell);
	return cell;
};

const clearCell = (cell: Element): void => {
	while (cell.firstChild) {
		cell.removeChild(cell.firstChild);
	}
	cell.removeAttribute('t');
};

const setCellValue = (
	document: Document,
	address: string,
	value: string | number | undefined,
	styleSourceAddress?: string,
): void => {
	const cell = ensureCell(document, address, styleSourceAddress);
	clearCell(cell);
	if (value === undefined || value === '') {
		return;
	}

	if (typeof value === 'number') {
		const numericValue = document.createElementNS(SPREADSHEET_NAMESPACE, 'v');
		numericValue.textContent = value.toString();
		cell.appendChild(numericValue);
		return;
	}

	cell.setAttribute('t', 'inlineStr');
	const inlineString = document.createElementNS(SPREADSHEET_NAMESPACE, 'is');
	const text = document.createElementNS(SPREADSHEET_NAMESPACE, 't');
	text.textContent = value;
	inlineString.appendChild(text);
	cell.appendChild(inlineString);
};

const clearRows = (
	document: Document,
	columns: string[],
	startRow = 8,
	maxRow = 1000,
): void => {
	Array.from(document.getElementsByTagName('c')).forEach(cell => {
		const address = cell.getAttribute('r') ?? '';
		const numericRow = rowNumber(address);
		if (
			numericRow >= startRow &&
			numericRow <= maxRow &&
			columns.includes(columnName(address))
		) {
			clearCell(cell);
		}
	});
};

const setColumnWidthInPixels = (
	document: Document,
	column: string,
	pixels: number,
): void => {
	const worksheet = document.getElementsByTagName('worksheet')[0];
	const sheetData = document.getElementsByTagName('sheetData')[0];
	if (!worksheet || !sheetData) {
		throw new Error('Cannot set column width on an invalid worksheet');
	}

	let columns: Element | undefined = findElement<Element>(
		document,
		'cols',
		() => true,
	);
	if (!columns) {
		columns = document.createElementNS(SPREADSHEET_NAMESPACE, 'cols');
		worksheet.insertBefore(columns, sheetData);
	}

	const targetColumn = columnNumber(column);
	const existingTarget = Array.from(columns.getElementsByTagName('col'))
		.map(element => element as Element)
		.find(element => {
			const min = parseInt(element.getAttribute('min') ?? '0', 10);
			const max = parseInt(element.getAttribute('max') ?? '0', 10);
			return min <= targetColumn && targetColumn <= max;
		});
	let target: Element;
	if (
		existingTarget &&
		existingTarget.getAttribute('min') === existingTarget.getAttribute('max')
	) {
		target = existingTarget;
	} else {
		target = document.createElementNS(SPREADSHEET_NAMESPACE, 'col');
		target.setAttribute('min', targetColumn.toString());
		target.setAttribute('max', targetColumn.toString());
		columns.appendChild(target);
	}

	target.setAttribute('width', ((pixels - 5) / 7).toString());
	target.setAttribute('customWidth', '1');
	target.removeAttribute('bestFit');
};

const setFormulaValue = (document: Document, address: string, value: number): void => {
	const cell = ensureCell(document, address);
	let numericValue = findElement<Element>(
		cell,
		'v',
		() => true,
	);
	if (!numericValue) {
		numericValue = document.createElementNS(SPREADSHEET_NAMESPACE, 'v');
		cell.appendChild(numericValue);
	}
	numericValue.textContent = value.toString();
};

const populateRows = (
	document: Document,
	items: api.member.goldstein.GoldsteinReportItem[],
	columns: [string, string, string],
): void => {
	items.forEach((item, index) => {
		const row = index + 8;
		setCellValue(document, `${columns[0]}${row}`, excelDate(item.date), `${columns[0]}8`);
		setCellValue(document, `${columns[1]}${row}`, item.description, `${columns[1]}8`);
		setCellValue(
			document,
			`${columns[2]}${row}`,
			item.note || undefined,
			`${columns[2]}8`,
		);
	});
};

const roundPoints = (points: number): number => Math.round(points * 100) / 100;

const updateDimension = (document: Document): void => {
	const dimension = document.getElementsByTagName('dimension')[0];
	const reference = dimension?.getAttribute('ref');
	const referenceParts = /:([A-Z]+)(\d+)$/.exec(reference ?? '');
	if (!dimension || !referenceParts) {
		return;
	}

	const maxRow = Math.max(
		...Array.from(document.getElementsByTagName('c')).map(cell =>
			rowNumber(cell.getAttribute('r') ?? ''),
		),
	);
	const referenceRow = parseInt(referenceParts[2], 10);
	if (maxRow > referenceRow) {
		dimension.setAttribute('ref', `A1:${referenceParts[1]}${maxRow}`);
	}
};

const editWorksheet = (
	archive: Zippable,
	sheetName: string,
	edit: (document: Document) => void,
): void => {
	const path = sheetPaths[sheetName];
	const document = parseWorksheet(archive[path] as Uint8Array);
	edit(document);
	updateDimension(document);
	archive[path] = serializeWorksheet(document);
};

const updateCachedTotals = (
	archive: Zippable,
	report: api.member.goldstein.GoldsteinReport,
): void => {
	const emergencyServicesRecorded = roundPoints(
		report.emergencyServices.reduce((total, item) => total + item.points, 0),
	);
	const emergencyServicesPoints = Math.min(emergencyServicesRecorded, 40);
	const staffPoints =
		(report.staffPosition
			? report.staffPosition.assignmentType === 'Command' ||
			  report.staffPosition.assignmentType === 'Region/NHQ staff'
				? 25
				: report.staffPosition.assignmentType === 'Group/Wing staff'
				? 15
				: 5
			: 0) + (report.committee ? 5 : 0);
	const professionalDevelopmentRecorded = report.professionalDevelopment.length * 5;
	const professionalDevelopmentPoints = Math.min(professionalDevelopmentRecorded, 20);
	const meetingPoints = Math.min(report.meetings.length, 25);
	const pointValues = [
		emergencyServicesPoints,
		0,
		professionalDevelopmentPoints,
		0,
		staffPoints,
		meetingPoints,
		0,
		0,
	];
	const pointTotalCells: { [address: string]: number } = {
		C14: pointValues.reduce((total, value) => total + value, 0),
	};
	pointValues.forEach((value, index) => {
		pointTotalCells[`C${index + 6}`] = value;
	});

	const totals: { [sheet: string]: { [address: string]: number } } = {
		ES: { A4: emergencyServicesRecorded, A6: emergencyServicesPoints },
		PA: { A4: 0, A6: 0 },
		PD: { A4: professionalDevelopmentRecorded, A6: professionalDevelopmentPoints },
		LDTA: { A4: 0, A6: 0 },
		Staff: { A4: staffPoints },
		Meetings: { A4: report.meetings.length, A6: meetingPoints },
		Comms: { A4: 0, A6: 0 },
		'Collateral Duty': { A4: 0, A6: 0 },
		'Point Totals': pointTotalCells,
	};

	Object.entries(totals).forEach(([sheet, cells]) =>
		editWorksheet(archive, sheet, document => {
			Object.entries(cells).forEach(([address, value]) =>
				setFormulaValue(document, address, value),
			);
		}),
	);
};

export const populateGoldsteinWorkbook = (
	template: ArrayBuffer,
	report: api.member.goldstein.GoldsteinReport,
): Uint8Array => {
	const archive = unzipSync(new Uint8Array(template)) as Zippable;
	editWorksheet(archive, 'Point Totals', document => {
		setCellValue(
			document,
			'B2',
			[
				report.member.memberRank,
				report.member.nameFirst,
				report.member.nameMiddle,
				report.member.nameLast,
				report.member.nameSuffix,
			]
				.filter(value => !!value)
				.join(' '),
		);
		setCellValue(document, 'B3', report.member.capid.toString().padStart(6, '0'));
		setCellValue(document, 'B4', report.year);
	});

	editWorksheet(archive, 'ES', document => {
		clearRows(document, ['A', 'B', 'C', 'D']);
		report.emergencyServices.forEach((item, index) => {
			const row = index + 8;
			setCellValue(document, `A${row}`, excelDate(item.date), 'A8');
			setCellValue(document, `B${row}`, item.description, 'B8');
			setCellValue(document, `C${row}`, roundPoints(item.points), 'C8');
			setCellValue(document, `D${row}`, item.note || undefined, 'D8');
		});
		if (!report.emergencyServices.length) {
			setCellValue(document, 'D8', report.notes.emergencyServices);
		}
	});
	editWorksheet(archive, 'PA', document => {
		clearRows(document, ['A', 'B', 'C']);
		setCellValue(document, 'C8', report.notes.publicAffairs);
	});
	editWorksheet(archive, 'PD', document => {
		clearRows(document, ['A', 'B', 'C']);
		populateRows(document, report.professionalDevelopment, ['A', 'B', 'C']);
	});
	editWorksheet(archive, 'LDTA', document => {
		clearRows(document, ['A', 'B', 'C']);
		setCellValue(document, 'C8', report.notes.longDurationTraining);
	});
	editWorksheet(archive, 'Staff', document => {
		clearRows(document, ['A', 'B', 'C', 'D'], 6, 7);
		if (report.staffPosition) {
			setCellValue(document, 'A6', excelDate(report.staffPosition.date));
			setCellValue(document, 'B6', report.staffPosition.position);
			setCellValue(document, 'C6', report.staffPosition.assignmentType);
			setCellValue(document, 'D6', report.staffPosition.note);
		} else {
			setCellValue(document, 'D6', report.notes.staff);
		}

		if (report.committee) {
			setCellValue(document, 'A7', excelDate(report.committee.date));
			setCellValue(document, 'B7', report.committee.position);
			setCellValue(document, 'C7', report.committee.assignmentType);
			setCellValue(document, 'D7', report.committee.note);
		}
	});
	editWorksheet(archive, 'Meetings', document => {
		clearRows(document, ['A', 'B', 'C']);
		setColumnWidthInPixels(document, 'C', 350);
		populateRows(document, report.meetings, ['A', 'B', 'C']);
	});
	editWorksheet(archive, 'Comms', document => {
		clearRows(document, ['A', 'B', 'C']);
		setCellValue(document, 'C8', report.notes.communications);
	});
	editWorksheet(archive, 'Collateral Duty', document => {
		clearRows(document, ['A', 'B', 'C', 'D']);
		setCellValue(document, 'D8', report.notes.collateralDuty);
	});

	updateCachedTotals(archive, report);

	const workbookPath = 'xl/workbook.xml';
	const workbook = parseWorksheet(archive[workbookPath] as Uint8Array);
	const calcProperties = workbook.getElementsByTagName('calcPr')[0];
	if (calcProperties) {
		calcProperties.setAttribute('fullCalcOnLoad', '1');
		calcProperties.setAttribute('forceFullCalc', '1');
		calcProperties.setAttribute('calcMode', 'auto');
	}
	archive[workbookPath] = serializeWorksheet(workbook);

	return zipSync(archive, { level: 6 });
};
