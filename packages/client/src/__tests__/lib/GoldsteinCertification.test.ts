import { api } from 'common-lib';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import {
	getGoldsteinCertificationFilename,
	getGoldsteinCertificationPoints,
	populateGoldsteinCertification,
} from '../../lib/GoldsteinCertification';

const cell = (): string =>
	'<w:tc><w:p><w:r><w:rPr/></w:r></w:p></w:tc>';

const table = (rows: number, columns: number): string =>
	`<w:tbl>${Array.from(
		{ length: rows },
		() => `<w:tr>${Array.from({ length: columns }, cell).join('')}</w:tr>`,
	).join('')}</w:tbl>`;

const template = (): ArrayBuffer => {
	const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:body>${[
		table(1, 2),
		table(2, 4),
		table(2, 3),
		table(2, 4),
		table(1, 6),
		table(17, 6),
		table(4, 5),
	].join('')}</w:body></w:document>`;
	const bytes = zipSync({ 'word/document.xml': strToU8(xml) });
	return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
};

const report: api.member.goldstein.GoldsteinReport = {
	year: 2026,
	member: {
		capid: 42,
		nameFirst: 'Test',
		nameLast: 'Member',
		nameMiddle: 'Q',
		nameSuffix: '',
		memberRank: 'Capt',
		unit: 'MD-001',
		organization: 'Test Squadron',
		dateJoinedMarylandWing: '2020-01-02',
		address: {
			street: '123 Main St',
			unit: 'Apt 4',
			city: 'Baltimore',
			state: 'MD',
			zip: '21201',
		},
	},
	emergencyServices: [
		{ date: '2026-01-01', description: 'Mission', points: 42, note: '' },
	],
	professionalDevelopment: Array.from({ length: 6 }, (_, index) => ({
		date: `2026-01-0${index + 1}`,
		description: 'Course',
		note: '',
	})),
	staffPosition: {
		date: '2025-01-01',
		position: 'Commander',
		assignmentType: 'Command',
		note: '',
	},
	committee: null,
	meetings: Array.from({ length: 30 }, () => ({
		date: '2026-02-01',
		description: 'Meeting',
		note: '',
	})),
	notes: {
		emergencyServices: '',
		publicAffairs: '',
		longDurationTraining: '',
		communications: '',
		collateralDuty: '',
		staff: '',
	},
};

describe('Goldstein certification', () => {
	it('uses the requested filename convention', () => {
		expect(getGoldsteinCertificationFilename(report.member, report.year)).toEqual(
			'Member-Test-2026-Certification-000042.docx',
		);
	});

	it('applies category caps and populates the Word template', () => {
		expect(getGoldsteinCertificationPoints(report)).toEqual({
			emergencyServices: 40,
			publicAffairs: 0,
			professionalDevelopment: 20,
			longDurationTraining: 0,
			staff: 25,
			meetings: 25,
			communications: 0,
			collateralDuty: 0,
			total: 110,
		});

		const output = unzipSync(populateGoldsteinCertification(template(), report));
		const xml = strFromU8(output['word/document.xml']);
		expect(xml).toContain('123 Main St');
		expect(xml).toContain('Apt 4');
		expect(xml).toContain('Test Squadron');
		expect(xml).toContain('000042');
		expect(xml).toContain('2020-01-02');
		expect(xml).toContain('Capt Test Q Member');
		expect(xml).toContain('<w:t>110</w:t>');
	});

	it('populates the checked-in certification template', () => {
		const templateBytes = readFileSync(
			resolve(process.cwd(), 'public/Goldstein_2026_Certification_Template.docx'),
		);
		const templateBuffer = templateBytes.buffer.slice(
			templateBytes.byteOffset,
			templateBytes.byteOffset + templateBytes.byteLength,
		);
		const output = unzipSync(
			populateGoldsteinCertification(templateBuffer, report),
		);
		const xml = strFromU8(output['word/document.xml']);
		const document = new DOMParser().parseFromString(xml, 'application/xml');
		const tables = Array.from(document.getElementsByTagNameNS(
			'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
			'tbl',
		));
		const eligibilityRows = Array.from(tables[5].children).filter(
			element => element.localName === 'tr',
		);
		const signatureCells = Array.from(eligibilityRows[16].children).filter(
			element => element.localName === 'tc',
		);

		expect(xml).toContain('123 Main St');
		expect(signatureCells[2].textContent).toContain('Capt Test Q Member');
		expect(signatureCells[1].textContent?.trim()).toEqual('');
		expect(xml).toContain('<w:t>2026</w:t>');
		expect(xml).toContain('<w:t>110</w:t>');
	});
});
