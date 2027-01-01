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

import { APIEither } from '../../api';

export interface GoldsteinCandidate {
	id: number;
	nameFirst: string;
	nameLast: string;
	nameMiddle: string;
	nameSuffix: string;
	memberRank: string;
	unit: string;
	organization: string;
}

export interface GoldsteinReportItem {
	date: string;
	description: string;
	note: string;
}

export interface GoldsteinEmergencyServicesItem extends GoldsteinReportItem {
	points: number;
}

export interface GoldsteinStaffItem {
	date: string;
	position: string;
	assignmentType:
		| 'Command'
		| 'Region/NHQ staff'
		| 'Group/Wing staff'
		| 'Squadron/Flight staff'
		| 'Committee';
	note: string;
}

export interface GoldsteinReport {
	year: number;
	member: {
		capid: number;
		nameFirst: string;
		nameLast: string;
		nameMiddle: string;
		nameSuffix: string;
		memberRank: string;
		unit: string;
		organization: string;
		dateJoinedMarylandWing: string | null;
		address: {
			street: string;
			unit: string;
			city: string;
			state: string;
			zip: string;
		} | null;
	};
	professionalDevelopment: GoldsteinReportItem[];
	emergencyServices: GoldsteinEmergencyServicesItem[];
	staffPosition: GoldsteinStaffItem | null;
	committee: GoldsteinStaffItem | null;
	meetings: GoldsteinReportItem[];
	notes: {
		emergencyServices: string;
		publicAffairs: string;
		longDurationTraining: string;
		communications: string;
		collateralDuty: string;
		staff: string;
	};
}

export interface GetCandidates {
	(params: {}, body: {}): APIEither<{
		members: GoldsteinCandidate[];
		years: number[];
	}>;

	url: '/api/member/goldstein/members';

	method: 'get';

	requiresMember: 'required';

	needsToken: false;

	useValidator: false;
}

export interface Get {
	(params: { capid: string; year: string }, body: {}): APIEither<GoldsteinReport>;

	url: '/api/member/goldstein/:capid/:year';

	method: 'get';

	requiresMember: 'required';

	needsToken: false;

	useValidator: false;
}

export interface AuditDownload {
	(
		params: {},
		body: {
			documentName: string;
			reportCAPID: number;
			reportYear: number;
			documentType: 'workbook' | 'certification';
		},
	): APIEither<void>;

	url: '/api/member/goldstein/audit';

	method: 'post';

	requiresMember: 'required';

	needsToken: false;

	useValidator: true;
}
