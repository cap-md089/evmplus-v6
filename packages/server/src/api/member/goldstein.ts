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

import {
	api,
	AccountObject,
	asyncLeft,
	AsyncEither,
	asyncRight,
	AttendanceStatus,
	errorGenerator,
	getORGIDsFromRegularCAPAccount,
	hasPermission,
	isRegularCAPAccountObject,
	isRioux,
	NHQ,
	Permissions,
	SessionType,
	User,
} from 'common-lib';
import {
	Backends,
	BasicAccountRequest,
	bindForArray,
	collectSqlResults,
	combineBackends,
	getDefaultAccountBackend,
	getRawMySQLBackend,
	PAM,
	RawMySQLBackend,
	ServerEither,
	withBackends,
	AccountBackend,
} from 'server-common';
import { Endpoint } from '../..';
import wrapper from '../../lib/wrapper';

const commandDuties = [
	'Commander',
	'Deputy Commander',
	'Vice Commander',
	'Chief of Staff',
];

interface RawMember {
	CAPID: number;
	NameFirst: string;
	NameLast: string;
	NameMiddle: string;
	NameSuffix: string;
	Rank: string;
	ORGID: number;
	Wing: string;
	Unit: string;
	Expiration: string;
	orgName: string;
}

interface MeetingRow {
	accountID: string;
	eventID: number;
	name: string;
	date: Date | null;
}

const getReportStart = (year: number): number => Date.UTC(year, 0, 1);
const getReportEnd = (year: number): number => Date.UTC(year + 1, 0, 1);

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

const isReportDate = (value: unknown, reportYear: number): boolean => {
	const date = getRecordDate(value);
	return (
		!!date &&
		date.getTime() >= getReportStart(reportYear) &&
		date.getTime() < getReportEnd(reportYear)
	);
};

const formatDate = (date: Date): string => date.toISOString().substring(0, 10);

const hasCommandDuty = (
	member: User,
	orgids: number[],
): boolean =>
	member.dutyPositions.some(
		duty =>
			duty.type === 'NHQ' &&
			orgids.includes(duty.orgid) &&
			commandDuties.some(title => duty.duty.trim().toLowerCase() === title.toLowerCase()),
	);

const getScope = (
	backend: Backends<[RawMySQLBackend, AccountBackend]>,
	req: { account: AccountObject; member: User },
): ServerEither<{ orgids: number[]; canSelect: boolean }> => {
	if (!isRegularCAPAccountObject(req.account)) {
		return asyncLeft<
			{ type: 'OTHER'; code: number; message: string },
			{ orgids: number[]; canSelect: boolean }
		>({
			type: 'OTHER',
			code: 400,
			message: 'This report is only available on CAP organization sites',
		});
	}

	const rootORGIDs = getORGIDsFromRegularCAPAccount(req.account);
	const hasPermissionForOthers =
		isRioux(req.member) ||
		hasPermission('PermissionManagement')(Permissions.PermissionManagement.FULL)(req.member) ||
		hasCommandDuty(req.member, rootORGIDs);

	return backend.getSubordinateCAPUnitIDs(req.account).map(orgids => ({
		orgids,
		canSelect: hasPermissionForOthers,
	}));
};

const getMembersSQL = (orgids: number[], schemaName: string, capid?: number): string => /* sql */ `
SELECT
	M.CAPID,
	M.doc ->> '$.NameFirst',
	M.doc ->> '$.NameLast',
	M.doc ->> '$.NameMiddle',
	M.doc ->> '$.NameSuffix',
	M.doc ->> '$.Rank',
	M.ORGID,
	M.doc ->> '$.Wing',
	M.doc ->> '$.Unit',
	M.doc ->> '$.Expiration',
	O.doc ->> '$.Name'
FROM ${schemaName}.NHQ_Member M
INNER JOIN ${schemaName}.NHQ_Organization O ON O.ORGID = M.ORGID
WHERE M.ORGID IN ${bindForArray(orgids)}
${capid === undefined ? '' : 'AND M.CAPID = ?'}
ORDER BY M.doc ->> '$.NameLast', M.doc ->> '$.NameFirst'`;

const stringValue = (value: unknown): string =>
	value === null || value === undefined ? '' : String(value);

const memberRowMapper = (row: unknown[]): RawMember => ({
	CAPID: parseInt(stringValue(row[0]) || '0', 10),
	NameFirst: stringValue(row[1]),
	NameLast: stringValue(row[2]),
	NameMiddle: stringValue(row[3]),
	NameSuffix: stringValue(row[4]),
	Rank: stringValue(row[5]),
	ORGID: parseInt(stringValue(row[6]) || '0', 10),
	Wing: stringValue(row[7]),
	Unit: stringValue(row[8]),
	Expiration: stringValue(row[9]),
	orgName: stringValue(row[10]),
});

const loadMembers = (
	backend: RawMySQLBackend,
	orgids: number[],
	capid?: number,
): ServerEither<RawMember[]> =>
	asyncRight(
		backend
			.getSession()
			.sql(getMembersSQL(orgids, backend.getSchema().getName(), capid))
			.bind(capid === undefined ? orgids : [...orgids, capid])
			.execute(),
		errorGenerator('Could not get members for the Goldstein workbook'),
	).map(result => result.fetchAll().map(memberRowMapper));

const toCandidate = (member: RawMember): api.member.goldstein.GoldsteinCandidate => ({
	id: member.CAPID,
	nameFirst: member.NameFirst,
	nameLast: member.NameLast,
	nameMiddle: member.NameMiddle,
	nameSuffix: member.NameSuffix,
	memberRank: member.Rank,
	unit: `${member.Wing}-${member.Unit}`,
	organization: member.orgName,
});

const getCandidateRows = (
	backend: RawMySQLBackend,
	orgids: number[],
): ServerEither<RawMember[]> =>
	loadMembers(backend, orgids).map(members =>
		members.filter(member => {
			const expiration = getRecordDate(member.Expiration);
			return !expiration || expiration.getTime() >= Date.now() - 90 * 24 * 60 * 60 * 1000;
		}),
	);

const getAvailableYears = (
	backend: RawMySQLBackend,
	_orgids: number[],
): ServerEither<number[]> => {
	void backend;
	void _orgids;
	const currentYear = new Date().getFullYear();
	return asyncRight(
		Array.from(
			{ length: currentYear - 2018 + 1 },
			(_, index) => currentYear - index,
		),
		errorGenerator('Could not determine available Goldstein report years'),
	);
};

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
const loadMemberCAPWATCHRows = <T extends { CAPID: number }>(
	backend: RawMySQLBackend,
	collectionName: string,
	capid: number,
) =>
	asyncRight(
		collectSqlResults<T>(
			backend
				.getSession()
				.sql(
					`SELECT doc FROM ${backend.getSchema().getName()}.${collectionName}
					WHERE JSON_UNQUOTE(JSON_EXTRACT(doc, '$.CAPID')) = ?`,
				)
				.bind([capid]),
		),
		errorGenerator(`Could not get ${collectionName} data for the Goldstein workbook`),
	);

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
const loadAchievementTypes = (backend: RawMySQLBackend) => {
	const collection = backend.getSchema().getCollection<NHQ.Achievements>('NHQ_Achievements');
	return asyncRight(
		collection.existsInDatabase(),
		errorGenerator('Could not check the CAPWATCH achievement lookup table'),
	).flatMap(exists =>
		exists
			? loadAllCAPWATCHRows<NHQ.Achievements>(backend, 'NHQ_Achievements')
			: asyncRight([], errorGenerator('Could not initialize achievement descriptions')),
	);
};

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
const loadAllCAPWATCHRows = <T>(
	backend: RawMySQLBackend,
	collectionName: string,
) =>
	asyncRight(
		collectSqlResults<T>(
			backend
				.getSession()
				.sql(`SELECT doc FROM ${backend.getSchema().getName()}.${collectionName}`),
		),
		errorGenerator(`Could not get ${collectionName} data for the Goldstein workbook`),
	);

const classifyStaffPosition = (
	position: NHQ.DutyPosition,
	organization: NHQ.Organization | undefined,
):
	| 'Command'
	| 'Region/NHQ staff'
	| 'Group/Wing staff'
	| 'Squadron/Flight staff' => {
	const duty = position.Duty.toLowerCase();
	if (
		duty === 'commander' ||
		duty === 'deputy commander' ||
		duty === 'vice commander' ||
		duty === 'chief of staff'
	) {
		return 'Command';
	}

	const scope = `${organization?.Scope ?? ''} ${organization?.Type ?? ''} ${position.Lvl}`.toLowerCase();
	if (scope.includes('region') || scope.includes('national') || scope.includes('nhq')) {
		return 'Region/NHQ staff';
	}
	if (scope.includes('group') || scope.includes('wing')) {
		return 'Group/Wing staff';
	}
	return 'Squadron/Flight staff';
};

const staffPoints = (
	assignmentType:
		| 'Command'
		| 'Region/NHQ staff'
		| 'Group/Wing staff'
		| 'Squadron/Flight staff',
): number => {
	switch (assignmentType) {
		case 'Command':
		case 'Region/NHQ staff':
			return 25;
		case 'Group/Wing staff':
			return 15;
		default:
			return 5;
	}
};

const buildReport = (
	backend: RawMySQLBackend,
	member: RawMember,
	reportYear: number,
): ServerEither<api.member.goldstein.GoldsteinReport> => {
	const capid = member.CAPID;

	return AsyncEither.All([
		loadMemberCAPWATCHRows<NHQ.Training>(backend, 'NHQ_Training', capid),
		loadMemberCAPWATCHRows<NHQ.SeniorLevel>(backend, 'NHQ_SeniorLevel', capid),
		loadMemberCAPWATCHRows<NHQ.MbrAchievements>(backend, 'NHQ_MbrAchievements', capid),
		loadAchievementTypes(backend),
		loadMemberCAPWATCHRows<NHQ.DutyPosition>(backend, 'NHQ_DutyPosition', capid),
		loadMemberCAPWATCHRows<NHQ.MbrCommittee>(backend, 'NHQ_MbrCommittee', capid),
		loadAllCAPWATCHRows<NHQ.Organization>(backend, 'NHQ_Organization'),
		asyncRight(
			backend
				.getSession()
				.sql(
					`SELECT A.accountID, A.eventID, E.doc ->> '$.name', E.doc ->> '$.meetDateTime'
					FROM ${backend.getSchema().getName()}.Attendance A
					INNER JOIN ${backend.getSchema().getName()}.Events E
						ON E.id = A.eventID AND E.accountID = A.accountID
					WHERE A.capID = ?
					AND A.doc ->> '$.status' = ?
					ORDER BY E.doc ->> '$.meetDateTime'`,
				)
				.bind([capid, AttendanceStatus.COMMITTEDATTENDED])
				.execute(),
			errorGenerator('Could not get EventManager attendance for the Goldstein workbook'),
		).map(result =>
			result.fetchAll().map(
				(row: unknown[]): MeetingRow => ({
					accountID: stringValue(row[0]),
					eventID: parseInt(stringValue(row[1]) || '0', 10),
					name: stringValue(row[2]) || 'CAP meeting',
					date: getRecordDate(row[3]),
				}),
			),
		),
	]).map(
		([
			training,
			seniorLevels,
			achievements,
			achievementTypes,
			dutyPositions,
			committees,
			organizations,
			meetingRows,
		]): api.member.goldstein.GoldsteinReport => {
			const professionalDevelopment = [
				...training
					.filter(item => isReportDate(item.Completed, reportYear))
					.map(item => ({
						date: formatDate(getRecordDate(item.Completed) as Date),
						description: item.TypeCrs,
						note: `CAPWATCH Training${item.HowComplete ? ` (${item.HowComplete})` : ''}`,
					})),
				...seniorLevels
					.filter(item => isReportDate(item.Completed, reportYear))
					.map(item => ({
						date: formatDate(getRecordDate(item.Completed) as Date),
						description: item.Lvl,
						note: 'CAPWATCH SeniorLevel',
					})),
				...achievements
					.filter(item => isReportDate(item.Completed, reportYear))
					.map(item => ({
						date: formatDate(getRecordDate(item.Completed) as Date),
						description:
							achievementTypes.find(type => type.AchvID === item.AchvID)?.Achv ??
							`Achievement ${item.AchvID}`,
						note: `CAPWATCH MbrAchievements (${item.Status})`,
					})),
			].sort((a, b) => a.date.localeCompare(b.date));

			const reportableStaffPositions = dutyPositions
				.map(position => {
					const organization = organizations.find(org => org.ORGID === position.ORGID);
					const assignmentType = classifyStaffPosition(position, organization);
					return {
						position,
						assignmentType,
						date: getRecordDate(position.DateMod),
					};
				})
				.filter(
					(item): item is typeof item & { date: Date } =>
						!!item.date && item.date.getUTCFullYear() + 1 === reportYear,
				)
				.sort(
					(a, b) =>
						staffPoints(b.assignmentType) - staffPoints(a.assignmentType) ||
						b.date.getTime() - a.date.getTime(),
				);

			const selectedStaff = reportableStaffPositions[0];
			const staffPosition = selectedStaff
				? {
						date: formatDate(selectedStaff.date),
						position: selectedStaff.position.Duty,
						assignmentType: selectedStaff.assignmentType,
						note: 'CAPWATCH DutyPosition.DateMod is used as the appointment date; confirm the one-year anniversary.',
				  }
				: null;

			const reportableCommittees = committees
				.map(committeeRecord => ({
					committee: committeeRecord,
					date: getRecordDate(committeeRecord.DateAssigned),
				}))
				.filter(
					(item): item is typeof item & { date: Date } =>
						!!item.date && item.date.getUTCFullYear() + 1 === reportYear,
				)
				.sort((a, b) => b.date.getTime() - a.date.getTime());
			const selectedCommittee = reportableCommittees[0];
			const committee = selectedCommittee
				? {
						date: formatDate(selectedCommittee.date),
						position: selectedCommittee.committee.Committee,
						assignmentType: 'Committee' as const,
						note: 'CAPWATCH MbrCommittee anniversary',
				  }
				: null;

			const meetings = meetingRows
				.filter(
					(item): item is typeof item & { date: Date } =>
						isReportDate(item.date, reportYear),
				)
				.map(item => ({
					date: formatDate(item.date),
					description: item.name,
					note: `EventManager attendance (${item.accountID}, event ${item.eventID})`,
				}));

			return {
				year: reportYear,
				member: {
					capid: member.CAPID,
					nameFirst: member.NameFirst,
					nameLast: member.NameLast,
					nameMiddle: member.NameMiddle,
					nameSuffix: member.NameSuffix,
					memberRank: member.Rank,
					unit: `${member.Wing}-${member.Unit}`,
					organization: member.orgName,
				},
				professionalDevelopment,
				staffPosition,
				committee,
				meetings,
				notes: {
					emergencyServices:
						'Not populated by this report. Emergency Services was explicitly excluded.',
					publicAffairs:
						'No reliable CAPWATCH or EventManager source is available; enter qualifying items manually.',
					longDurationTraining:
						'Not populated: CAPWATCH does not verify a 5-continuous-day staff role.',
					communications:
						'No reliable CAPWATCH or EventManager source is available; enter radio net check-ins manually.',
					collateralDuty:
						'No reliable CAPWATCH or EventManager source is available; enter qualifying hours manually.',
					staff:
						'DutyPosition data uses DateMod as the appointment date and requires member verification.',
				},
			};
		},
	);
};

const commonBackend = combineBackends<
	BasicAccountRequest,
	[RawMySQLBackend, AccountBackend]
>(getRawMySQLBackend, getDefaultAccountBackend());

export const candidates: Endpoint<
	Backends<[RawMySQLBackend, AccountBackend]>,
	api.member.goldstein.GetCandidates
> = backend =>
	PAM.RequireSessionType(SessionType.REGULAR)(req =>
		getScope(backend, req).flatMap(({ orgids, canSelect }) =>
			AsyncEither.All([
				getCandidateRows(backend, orgids).map(members =>
					(canSelect
						? members
						: members.filter(member => member.CAPID === req.member.id)
					).map(toCandidate),
				),
				getAvailableYears(backend, orgids),
			]).map(([members, years]) =>
				wrapper({
					members,
					years,
				}),
			),
		),
	);

export const report: Endpoint<
	Backends<[RawMySQLBackend, AccountBackend]>,
	api.member.goldstein.Get
> = backend =>
	PAM.RequireSessionType(SessionType.REGULAR)(req => {
		const capid = parseInt(req.params.capid, 10);
		const reportYear = parseInt(req.params.year, 10);
		if (
			!Number.isInteger(capid) ||
			capid <= 0 ||
			!Number.isInteger(reportYear) ||
			reportYear < 1900 ||
			reportYear > new Date().getFullYear() ||
			req.member.type !== 'CAPNHQMember'
		) {
			return asyncLeft({
				type: 'OTHER',
				code: 400,
				message: 'A valid CAP NHQ member is required',
			});
		}

		const selfRequest = req.member.id === capid;
		return getScope(backend, req).flatMap(({ orgids, canSelect }) =>
			loadMembers(backend, orgids, capid).flatMap(members => {
				const member = members[0];
				if (!member || (!selfRequest && (!canSelect || !orgids.includes(member.ORGID)))) {
					return asyncLeft<
						{ type: 'OTHER'; code: number; message: string },
						api.member.goldstein.GoldsteinReport
					>({
						type: 'OTHER',
						code: 403,
						message: 'You do not have permission to generate this member report',
					});
				}

				return buildReport(backend, member, reportYear);
			}),
		).map(wrapper);
	});

export const candidatesEndpoint = withBackends(candidates, commonBackend);

export default withBackends(report, commonBackend);
