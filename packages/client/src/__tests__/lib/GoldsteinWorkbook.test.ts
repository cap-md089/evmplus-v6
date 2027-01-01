import { api } from 'common-lib';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import {
	getGoldsteinWorkbookFilename,
	populateGoldsteinWorkbook,
} from '../../lib/GoldsteinWorkbook';

const worksheet = (extra = ''): Uint8Array =>
	strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<dimension ref="A1:D20"/>
<sheetData>
<row r="4"><c r="A4"><f>SUM(C:C)</f><v>0</v></c></row>
<row r="6"><c r="A6"><f>MIN(A4,A5)</f><v>0</v></c></row>
<row r="8"><c r="A8" s="1"/><c r="B8" s="2"/><c r="C8" s="3"/><c r="D8" s="4"/></row>
</sheetData>${extra}</worksheet>`);

const template = (): ArrayBuffer => {
	const archive = {
		'xl/workbook.xml': strToU8(
			'<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><calcPr calcMode="auto"/></workbook>',
		),
		'xl/worksheets/sheet2.xml': worksheet(),
		'xl/worksheets/sheet3.xml': worksheet(
			'<dataValidations count="1"><dataValidation type="list"/></dataValidations>',
		),
		'xl/worksheets/sheet4.xml': worksheet(),
		'xl/worksheets/sheet5.xml': worksheet(),
		'xl/worksheets/sheet6.xml': worksheet(),
		'xl/worksheets/sheet7.xml': worksheet(
			'<dataValidations count="1"><dataValidation type="list"/></dataValidations>',
		),
		'xl/worksheets/sheet8.xml': worksheet(),
		'xl/worksheets/sheet9.xml': worksheet(),
		'xl/worksheets/sheet10.xml': worksheet(),
		'xl/media/image1.jpeg': new Uint8Array([1, 2, 3]),
	};
	const bytes = zipSync(archive);
	return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
};

const report: api.member.goldstein.GoldsteinReport = {
	year: 2026,
	member: {
		capid: 42,
		nameFirst: 'Test',
		nameLast: 'Member',
		nameMiddle: '',
		nameSuffix: '',
		memberRank: 'Capt',
		unit: 'MD-001',
		organization: 'Test Unit',
		dateJoinedMarylandWing: '2020-01-01',
		address: {
			street: '1 Test Street',
			unit: '',
			city: 'Baltimore',
			state: 'MD',
			zip: '21201',
		},
	},
	emergencyServices: [
		{
			date: '2026-02-20',
			description: 'SAR TRNG - 26-T-3754 / A0024 - KGAI to KGAI',
			points: 2.5,
			note: '1.67 flight hours; mission symbol A5; aircraft N893CP',
		},
	],
	professionalDevelopment: Array.from({ length: 5 }, (_, index) => ({
		date: `2026-01-${(index + 1).toString().padStart(2, '0')}`,
		description: `Course ${index + 1}`,
		note: 'CAPWATCH Training',
	})),
	staffPosition: {
		date: '2025-03-04',
		position: 'Commander',
		assignmentType: 'Command',
		note: 'Confirm anniversary',
	},
	committee: null,
	meetings: [
		{
			date: '2026-03-05',
			description: 'Squadron meeting',
			note: 'EventManager attendance',
		},
	],
	notes: {
		emergencyServices: 'ES not populated',
		publicAffairs: 'PA not populated',
		longDurationTraining: 'LDTA not populated',
		communications: 'Comms not populated',
		collateralDuty: 'Collateral duty not populated',
		staff: 'No staff data',
	},
};

const cell = (xml: string, address: string): Element | null => {
	const document = new DOMParser().parseFromString(xml, 'application/xml');
	return (
		Array.from(document.getElementsByTagName('c')).find(
			item => item.getAttribute('r') === address,
		) ?? null
	);
};

const cellValue = (xml: string, address: string): string =>
	cell(xml, address)?.getElementsByTagName('v')[0]?.textContent ??
	cell(xml, address)?.textContent ??
	'';

const column = (xml: string, index: number): Element | null => {
	const document = new DOMParser().parseFromString(xml, 'application/xml');
	return (
		Array.from(document.getElementsByTagName('col')).find(
			item => parseInt(item.getAttribute('min') ?? '0', 10) === index,
		) ?? null
	);
};

describe('Goldstein workbook', () => {
	it('uses the requested filename convention', () => {
		expect(getGoldsteinWorkbookFilename(report.member, report.year)).toEqual(
			'Member-Test-2026-Workbook-000042.xlsx',
		);
	});

	it('preserves workbook assets and validation while updating report cells', () => {
		const output = unzipSync(populateGoldsteinWorkbook(template(), report));
		const pointTotals = strFromU8(output['xl/worksheets/sheet2.xml']);
		const professionalDevelopment = strFromU8(output['xl/worksheets/sheet5.xml']);
		const staff = strFromU8(output['xl/worksheets/sheet7.xml']);
		const emergencyServices = strFromU8(output['xl/worksheets/sheet3.xml']);
		const meetings = strFromU8(output['xl/worksheets/sheet8.xml']);

		expect(cellValue(pointTotals, 'B2')).toEqual('Capt Test Member');
		expect(cellValue(pointTotals, 'B3')).toEqual('000042');
		expect(cellValue(pointTotals, 'C14')).toEqual('48.5');
		expect(cellValue(professionalDevelopment, 'B8')).toEqual('Course 1');
		expect(cellValue(professionalDevelopment, 'A4')).toEqual('25');
		expect(cellValue(professionalDevelopment, 'A6')).toEqual('20');
		expect(cellValue(staff, 'C6')).toEqual('Command');
		expect(cellValue(emergencyServices, 'B8')).toEqual(
			'SAR TRNG - 26-T-3754 / A0024 - KGAI to KGAI',
		);
		expect(cellValue(emergencyServices, 'C8')).toEqual('2.5');
		expect(cellValue(emergencyServices, 'A4')).toEqual('2.5');
		expect(parseFloat(column(meetings, 3)?.getAttribute('width') ?? '0')).toBeCloseTo(
			(350 - 5) / 7,
		);
		expect(output['xl/media/image1.jpeg']).toEqual(new Uint8Array([1, 2, 3]));
		expect(staff).toContain('dataValidations');
		expect(
			strFromU8(output['xl/workbook.xml']),
		).toContain('fullCalcOnLoad="1"');
	});

	it('populates the checked-in workbook template', () => {
		const templateBytes = readFileSync(
			resolve(process.cwd(), 'public/Goldstein_2026_Workbook.xlsx'),
		);
		const templateBuffer = templateBytes.buffer.slice(
			templateBytes.byteOffset,
			templateBytes.byteOffset + templateBytes.byteLength,
		);
		const output = unzipSync(populateGoldsteinWorkbook(templateBuffer, report));

		expect(strFromU8(output['xl/worksheets/sheet3.xml'])).toContain(
			'SAR TRNG - 26-T-3754 / A0024 - KGAI to KGAI',
		);
		expect(strFromU8(output['xl/worksheets/sheet8.xml'])).toContain(
			'width="49.285714285714285"',
		);
		expect(output['xl/media/image1.jpeg']).toBeDefined();
	});
});
