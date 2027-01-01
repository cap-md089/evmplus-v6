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
	AuditableEventType,
	destroy,
	errorGenerator,
	getORGIDsFromRegularCAPAccount,
	hasPermission,
	isRegularCAPAccountObject,
	isRioux,
	NHQ,
	Permissions,
	GoldsteinDocumentAudit,
	SessionType,
	toReference,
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
import {
	getAirSortiePoints,
	getRecordDate,
	isQualifyingEmergencyServicesTask,
} from './goldsteinRules';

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
	Joined: string;
	OrgJoined: string;
	orgName: string;
}

interface MemberAddress {
	priority: string;
	type: string;
	street: string;
	unit: string;
	city: string;
	state: string;
	zip: string;
}

interface MeetingRow {
	accountID: string;
	eventID: number;
	name: string;
	date: Date | null;
}

interface AirSortieRow {
	pilotCAPID: number;
	missionSymbol: string;
	sortieDate: Date | null;
	tailNumber: string;
	missionAndSortieNumber: string;
	depart: string;
	arrive: string;
	hours: number;
	sortieType: string;
	objective: string;
	sourceFile: string;
	sourceSheet: string;
	sourceRow: number;
}

interface QualifyingTaskRow {
	memberTaskCreditID: number;
	taskID: number;
	completed: Date | null;
	taskName: string;
	description: string;
	comments: string;
}

const getReportStart = (year: number): number => Date.UTC(year, 0, 1);
const getReportEnd = (year: number): number => Date.UTC(year + 1, 0, 1);

const cleanFilenamePart = (value: string): string =>
	value
		.trim()
		.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
		.replace(/\s+/g, '-')
		.replace(/-+/g, '-')
		.replace(/^-|-$/g, '');

const expectedDocumentFilename = (
	member: RawMember,
	year: number,
	documentType: 'workbook' | 'certification',
): string => {
	const lastName = cleanFilenamePart(member.NameLast);
	const firstName = cleanFilenamePart(member.NameFirst);
	const capid = member.CAPID.toString().padStart(6, '0');
	return documentType === 'certification'
		? `${lastName}-${firstName}-${year}-Certification-${capid}.docx`
		: `${lastName}-${firstName}-${year}-Workbook-${capid}.xlsx`;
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
	M.doc ->> '$.Joined',
	M.doc ->> '$.OrgJoined',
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
	Joined: stringValue(row[10]),
	OrgJoined: stringValue(row[11]),
	orgName: stringValue(row[12]),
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

const tableExists = (
	backend: RawMySQLBackend,
	tableName: string,
): ServerEither<boolean> =>
	asyncRight(
		backend
			.getSession()
			.sql(
				`SELECT 1
				FROM INFORMATION_SCHEMA.TABLES
				WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
				LIMIT 1`,
			)
			.bind([backend.getSchema().getName(), tableName])
			.execute(),
		errorGenerator(`Could not check the ${tableName} table for the Goldstein workbook`),
	).map(result => result.fetchOne() !== null);

const isMissingTableError = (error: unknown): boolean =>
	(error as { info?: { code?: number } })?.info?.code === 1146;

const loadAirSorties = (
	backend: RawMySQLBackend,
	capid: number,
): ServerEither<AirSortieRow[]> =>
	asyncRight(
		(async (): Promise<unknown[][]> => {
			try {
				const result = await backend
					.getSession()
					.sql(
						`SELECT pilotCAPID, missionSymbol, sortieDate, tailNumber,
							missionAndSortieNumber, depart, arrive, hours, sortieType,
							objective, sourceFile, sourceSheet, sourceRow
						FROM ${backend.getSchema().getName()}.GoldsteinAirSorties
						WHERE pilotCAPID = ?
						ORDER BY sortieDate`,
					)
					.bind([capid])
					.execute();
				return result.fetchAll() as unknown[][];
			} catch (error) {
				if (isMissingTableError(error)) {
					return [];
				}
				throw error;
			}
		})(),
		errorGenerator('Could not get imported air sorties for the Goldstein workbook'),
	).map(rows =>
		rows.map(
			(row: unknown[]): AirSortieRow => ({
				pilotCAPID: parseInt(stringValue(row[0]) || '0', 10),
				missionSymbol: stringValue(row[1]),
				sortieDate: getRecordDate(row[2]),
				tailNumber: stringValue(row[3]),
				missionAndSortieNumber: stringValue(row[4]),
				depart: stringValue(row[5]),
				arrive: stringValue(row[6]),
				hours: parseFloat(stringValue(row[7]) || '0'),
				sortieType: stringValue(row[8]),
				objective: stringValue(row[9]),
				sourceFile: stringValue(row[10]),
				sourceSheet: stringValue(row[11]),
				sourceRow: parseInt(stringValue(row[12]) || '0', 10),
			}),
		),
	);

const loadQualifyingTasks = (
	backend: RawMySQLBackend,
	capid: number,
): ServerEither<QualifyingTaskRow[]> =>
	AsyncEither.All([
		tableExists(backend, 'NHQ_PL_MemberTaskCredit'),
		tableExists(backend, 'NHQ_PL_Tasks'),
	]).flatMap(([memberTasksExist, tasksExist]) =>
		memberTasksExist && tasksExist
			? asyncRight(
					backend
						.getSession()
						.sql(
							`SELECT
								MTC.doc ->> '$.MemberTaskCreditID',
								MTC.doc ->> '$.TaskID',
								MTC.doc ->> '$.Completed',
								T.doc ->> '$.TaskName',
								T.doc ->> '$.Description',
								MTC.doc ->> '$.Comments'
							FROM ${backend.getSchema().getName()}.NHQ_PL_MemberTaskCredit MTC
							INNER JOIN ${backend.getSchema().getName()}.NHQ_PL_Tasks T
								ON T.doc ->> '$.TaskID' = MTC.doc ->> '$.TaskID'
							WHERE MTC.doc ->> '$.CAPID' = ?
							ORDER BY MTC.doc ->> '$.Completed'`,
						)
						.bind([capid])
						.execute(),
					errorGenerator(
						'Could not get CAPWATCH task events for the Goldstein workbook',
					),
			  ).map(result =>
					result.fetchAll().map(
						(row: unknown[]): QualifyingTaskRow => ({
							memberTaskCreditID: parseInt(stringValue(row[0]) || '0', 10),
							taskID: parseInt(stringValue(row[1]) || '0', 10),
							completed: getRecordDate(row[2]),
							taskName: stringValue(row[3]),
							description: stringValue(row[4]),
							comments: stringValue(row[5]),
						}),
					),
			  )
			: asyncRight(
					[],
					errorGenerator(
						'Could not initialize CAPWATCH task data for the Goldstein workbook',
					),
			  ),
	);

const loadMemberAddress = (
	backend: RawMySQLBackend,
	capid: number,
): ServerEither<MemberAddress | null> =>
	tableExists(backend, 'NHQ_MbrAddresses').flatMap(exists =>
		exists
			? asyncRight(
					backend
						.getSession()
						.sql(
							`SELECT
								doc ->> '$.Priority',
								doc ->> '$.Type',
								doc ->> '$.Addr1',
								doc ->> '$.Addr2',
								doc ->> '$.City',
								doc ->> '$.State',
								doc ->> '$.Zip'
							FROM ${backend.getSchema().getName()}.NHQ_MbrAddresses
							WHERE doc ->> '$.CAPID' = ?
							ORDER BY
								CASE WHEN UPPER(doc ->> '$.Priority') = 'PRIMARY' THEN 0 ELSE 1 END,
								doc ->> '$.DateMod' DESC`,
						)
						.bind([capid])
						.execute(),
					errorGenerator(
						'Could not get member address for the Goldstein certification',
					),
			  ).map(result => {
					const row = result.fetchOne() as unknown[] | null;
					return row
						? {
								priority: stringValue(row[0]),
								type: stringValue(row[1]),
								street: stringValue(row[2]),
								unit: stringValue(row[3]),
								city: stringValue(row[4]),
								state: stringValue(row[5]),
								zip: stringValue(row[6]),
						  }
						: null;
			  })
			: asyncRight(
					null,
					errorGenerator(
						'Could not initialize member address data for the Goldstein certification',
					),
			  ),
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
		loadAirSorties(backend, capid),
		loadQualifyingTasks(backend, capid),
		AsyncEither.All([
			loadMemberAddress(backend, capid),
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
				errorGenerator(
					'Could not get EventManager attendance for the Goldstein workbook',
				),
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
		]),
	]).map(
		([
			training,
			seniorLevels,
			achievements,
			achievementTypes,
			dutyPositions,
			committees,
			organizations,
			airSorties,
			taskRows,
			[memberAddress, meetingRows],
		]): api.member.goldstein.GoldsteinReport => {
			const marylandWingJoinDate =
				getRecordDate(member.OrgJoined) ?? getRecordDate(member.Joined);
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

			const emergencyServices = [
				...airSorties
					.filter(
						(item): item is typeof item & { sortieDate: Date } =>
							isReportDate(item.sortieDate, reportYear),
					)
					.map(item => {
						const points = getAirSortiePoints(item.hours, item.missionSymbol);
						const route = [item.depart, item.arrive].filter(Boolean).join(' to ');
						return {
							date: formatDate(item.sortieDate),
							description: [
								item.sortieType || 'CAP air sortie',
								item.missionAndSortieNumber,
								route,
							]
								.filter(Boolean)
								.join(' - '),
							points,
							note: [
								`${item.hours.toFixed(2)} flight hour${item.hours === 1 ? '' : 's'}`,
								item.missionSymbol
									? `mission symbol ${item.missionSymbol}`
									: '',
								item.tailNumber ? `aircraft ${item.tailNumber}` : '',
								`imported from ${item.sourceFile} (${item.sourceSheet}, row ${item.sourceRow})`,
								item.objective,
							]
								.filter(Boolean)
								.join('; '),
						};
					}),
				...taskRows
					.filter(
						(item): item is typeof item & { completed: Date } =>
							isReportDate(item.completed, reportYear) &&
							isQualifyingEmergencyServicesTask(
								item.taskName,
								item.description,
							),
					)
					.map(item => ({
						date: formatDate(item.completed),
						description: item.taskName,
						points: 5,
						note: [
							`CAPWATCH task ${item.taskID}; completion ${item.memberTaskCreditID}`,
							item.description,
							item.comments,
						]
							.filter(Boolean)
							.join('; '),
					})),
			].sort((a, b) => a.date.localeCompare(b.date));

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
					dateJoinedMarylandWing: marylandWingJoinDate
						? formatDate(marylandWingJoinDate)
						: null,
					address: memberAddress,
				},
				emergencyServices,
				professionalDevelopment,
				staffPosition,
				committee,
				meetings,
				notes: {
					emergencyServices:
						emergencyServices.length === 0
							? 'No imported air sorties or qualifying CAPWATCH ES specialty tasks were found for this year.'
							: '',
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

const auditDownload: Endpoint<
	Backends<[RawMySQLBackend, AccountBackend]>,
	api.member.goldstein.AuditDownload
> = backend =>
	PAM.RequireSessionType(SessionType.REGULAR)(req => {
			const reportCAPID = req.body.reportCAPID;
			const reportYear = req.body.reportYear;
			const documentType = req.body.documentType;
			if (
				req.member.type !== 'CAPNHQMember' ||
				typeof req.body.documentName !== 'string' ||
				!req.body.documentName.trim() ||
				!Number.isInteger(reportCAPID) ||
				reportCAPID <= 0 ||
				!Number.isInteger(reportYear) ||
				reportYear < 1900 ||
				reportYear > new Date().getFullYear() ||
				(documentType !== 'workbook' && documentType !== 'certification')
			) {
				return asyncLeft({
					type: 'OTHER',
					code: 400,
					message: 'A valid CAP member and document name are required',
				});
			}

			const selfRequest = req.member.id === reportCAPID;
			return getScope(backend, req).flatMap(({ orgids, canSelect }) =>
				loadMembers(backend, orgids, reportCAPID).flatMap(members => {
					const member = members[0];
					if (!member || (!selfRequest && (!canSelect || !orgids.includes(member.ORGID)))) {
						return asyncLeft({
							type: 'OTHER',
							code: 403,
							message: 'You do not have permission to audit this report download',
						});
					}

					const documentName = req.body.documentName.trim();
					if (
						documentName !==
						expectedDocumentFilename(member, reportYear, documentType)
					) {
						return asyncLeft({
							type: 'OTHER',
							code: 400,
							message: 'The document name does not match the requested report',
						});
					}

					const audit: GoldsteinDocumentAudit = {
						target: 'GoldsteinDocument',
						actor: toReference(req.member),
						actorName: [
							req.member.nameFirst,
							req.member.nameMiddle,
							req.member.nameLast,
							req.member.nameSuffix,
						]
							.filter(Boolean)
							.join(' '),
						actorRank: req.member.memberRank,
						accountID: req.account.id,
						documentName,
						reportCAPID,
						reportYear,
						documentType,
						targetID: `${reportCAPID}:${reportYear}:${documentType}`,
						timestamp: Date.now(),
						type: AuditableEventType.ADD,
					};

					return asyncRight(
						backend
							.getSchema()
							.getCollection<GoldsteinDocumentAudit>('Audits')
							.add(audit)
							.execute(),
						errorGenerator('Could not audit the Goldstein document download'),
					)
						.map(destroy)
						.map(wrapper);
				}),
			);
	});

export const auditDownloadEndpoint = withBackends(auditDownload, commonBackend);

export default withBackends(report, commonBackend);
