/**
 * Copyright (C) 2026 Glenn Rioux
 *
 * This file is part of Event Manager.
 */

import { api } from 'common-lib';
import { strFromU8, strToU8, unzipSync, zipSync, Zippable } from 'fflate';

const WORD_NAMESPACE = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

const cleanFilenamePart = (value: string): string =>
	value
		.trim()
		.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
		.replace(/\s+/g, '-')
		.replace(/-+/g, '-')
		.replace(/^-|-$/g, '');

const roundPoints = (points: number): number => Math.round(points * 100) / 100;

export interface GoldsteinCertificationPoints {
	emergencyServices: number;
	publicAffairs: number;
	professionalDevelopment: number;
	longDurationTraining: number;
	staff: number;
	meetings: number;
	communications: number;
	collateralDuty: number;
	total: number;
}

export const getGoldsteinCertificationPoints = (
	report: api.member.goldstein.GoldsteinReport,
): GoldsteinCertificationPoints => {
	const emergencyServices = Math.min(
		roundPoints(
			report.emergencyServices.reduce((total, item) => total + item.points, 0),
		),
		40,
	);
	const professionalDevelopment = Math.min(
		report.professionalDevelopment.length * 5,
		20,
	);
	const staff =
		(report.staffPosition
			? report.staffPosition.assignmentType === 'Command' ||
			  report.staffPosition.assignmentType === 'Region/NHQ staff'
				? 25
				: report.staffPosition.assignmentType === 'Group/Wing staff'
				? 15
				: 5
			: 0) + (report.committee ? 5 : 0);
	const meetings = Math.min(report.meetings.length, 25);

	return {
		emergencyServices,
		publicAffairs: 0,
		professionalDevelopment,
		longDurationTraining: 0,
		staff,
		meetings,
		communications: 0,
		collateralDuty: 0,
		total:
			emergencyServices +
			professionalDevelopment +
			staff +
			meetings,
	};
};

export const getGoldsteinCertificationFilename = (
	member: api.member.goldstein.GoldsteinReport['member'],
	year: number,
): string =>
	`${cleanFilenamePart(member.nameLast)}-${cleanFilenamePart(
		member.nameFirst,
	)}-${year}-Certification-${member.capid.toString().padStart(6, '0')}.docx`;

const parseDocument = (document: Uint8Array): Document =>
	new DOMParser().parseFromString(strFromU8(document), 'application/xml');

const serializeDocument = (document: Document): Uint8Array =>
	strToU8(new XMLSerializer().serializeToString(document));

const getFormTables = (document: Document): Element[] => {
	const body = document.getElementsByTagNameNS(WORD_NAMESPACE, 'body')[0];
	return body
		? Array.from(body.children).filter(
				element => element.namespaceURI === WORD_NAMESPACE && element.localName === 'tbl',
		  )
		: [];
};

const getTableCell = (
	tables: Element[],
	table: number,
	row: number,
	column: number,
): Element => {
	const selectedTable = tables[table];
	const selectedRow = selectedTable
		? Array.from(selectedTable.children).filter(
				element => element.namespaceURI === WORD_NAMESPACE && element.localName === 'tr',
		  )[row]
		: undefined;
	const cell = selectedRow
		? Array.from(selectedRow.children).filter(
				element => element.namespaceURI === WORD_NAMESPACE && element.localName === 'tc',
		  )[column]
		: undefined;
	if (!cell) {
		throw new Error(
			`Could not find certification field at table ${table}, row ${row}, column ${column}`,
		);
	}
	return cell;
};

const setCellText = (
	document: Document,
	tables: Element[],
	table: number,
	row: number,
	column: number,
	value: string | number | null,
): void => {
	const cell = getTableCell(tables, table, row, column);
	const paragraph =
		cell.getElementsByTagNameNS(WORD_NAMESPACE, 'p')[0] ??
		cell.appendChild(document.createElementNS(WORD_NAMESPACE, 'p'));
	const runs = cell.getElementsByTagNameNS(WORD_NAMESPACE, 'r');
	Array.from(cell.getElementsByTagNameNS(WORD_NAMESPACE, 't')).forEach(existingText =>
		existingText.parentNode?.removeChild(existingText),
	);

	if (value === null || value === '') {
		return;
	}

	const run =
		runs[0] ??
		paragraph.appendChild(document.createElementNS(WORD_NAMESPACE, 'r'));
	const textNode = document.createElementNS(WORD_NAMESPACE, 't');
	if (/^\s|\s$/.test(value.toString())) {
		textNode.setAttributeNS(
			'http://www.w3.org/XML/1998/namespace',
			'xml:space',
			'preserve',
		);
	}
	textNode.textContent = value.toString();
	run.appendChild(textNode);
};

const fullName = (member: api.member.goldstein.GoldsteinReport['member']): string =>
	[
		member.memberRank,
		member.nameFirst,
		member.nameMiddle,
		member.nameLast,
		member.nameSuffix,
	]
		.filter(Boolean)
		.join(' ');

export const populateGoldsteinCertification = (
	template: ArrayBuffer,
	report: api.member.goldstein.GoldsteinReport,
): Uint8Array => {
	const archive = unzipSync(new Uint8Array(template)) as Zippable;
	const documentPath = 'word/document.xml';
	const document = parseDocument(archive[documentPath] as Uint8Array);
	const tables = getFormTables(document);
	const member = report.member;
	const points = getGoldsteinCertificationPoints(report);

	setCellText(document, tables, 1, 0, 1, report.year);
	setCellText(document, tables, 1, 1, 1, member.nameLast);
	setCellText(document, tables, 1, 1, 2, member.nameFirst);
	setCellText(document, tables, 1, 1, 3, member.nameMiddle.substring(0, 1));
	setCellText(document, tables, 2, 0, 1, member.address?.street ?? '');
	setCellText(document, tables, 2, 0, 2, member.address?.unit ?? '');
	setCellText(document, tables, 3, 0, 1, member.address?.city ?? '');
	setCellText(document, tables, 3, 0, 2, member.address?.state ?? '');
	setCellText(document, tables, 3, 0, 3, member.address?.zip ?? '');
	setCellText(document, tables, 4, 0, 1, member.capid.toString().padStart(6, '0'));
	setCellText(document, tables, 4, 0, 3, member.organization);
	setCellText(document, tables, 4, 0, 5, member.unit);

	[
		points.emergencyServices,
		points.publicAffairs,
		points.professionalDevelopment,
		points.longDurationTraining,
		points.staff,
		points.meetings,
		points.communications,
		points.collateralDuty,
	].forEach((value, index) =>
		setCellText(document, tables, 5, index + 1, 1, value),
	);
	setCellText(document, tables, 5, 9, 2, points.total);
	setCellText(document, tables, 5, 12, 1, member.dateJoinedMarylandWing);
	setCellText(document, tables, 5, 16, 2, fullName(member));

	archive[documentPath] = serializeDocument(document);
	return zipSync(archive, { level: 6 });
};
