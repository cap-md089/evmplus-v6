/**
 * Copyright (C) 2020 Andrew Rioux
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
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with Event Manager.  If not, see <http://www.gnu.org/licenses/>.
 */

import {
	api,
	AsyncEither,
	asyncRight,
	destroy,
	Either,
	errorGenerator,
	getMemberName,
	MemberReference,
	parseStringMemberReference,
	Permissions,
	Right,
	areMembersTheSame,
	ServerError,
	SessionType,
	StoredMemberPermissions,
	stringifyMemberReference,
} from 'common-lib';
import {
	Backends,
	getCombinedPAMBackend,
	MemberBackend,
	PAM,
	withBackends,
} from 'server-common';
import { Endpoint } from '../../..';
import wrapper from '../../../lib/wrapper';

const simplifyInputs = (
	roles: api.member.permissions.PermissionInformation[],
): api.member.permissions.PermissionInformation[] => {
	const members: { [key: string]: api.member.permissions.PermissionInformation } = {};

	for (const role of roles) {
		const key = stringifyMemberReference(role.member);

		members[key] = {
			...role,
			permissions: role.permissions,
		};
	}

	return Object.keys(members).map(key => {
		const role = members[key];

		return {
			...role,
			member: (parseStringMemberReference(key) as Right<MemberReference>).value,
		};
	});
};

export const func: Endpoint<
	Backends<[MemberBackend, PAM.PAMBackend]>,
	api.member.permissions.SetPermissions
> = backend =>
	PAM.RequiresPermission(
		'PermissionManagement',
		Permissions.PermissionManagement.FULL,
	)(
		PAM.RequireSessionType(SessionType.REGULAR)(req =>
			asyncRight(
				req.mysqlx
					.getCollection<StoredMemberPermissions>('UserPermissions')
					.find('accountID = :accountID')
					.bind('accountID', req.account.id)
					.execute(),
				errorGenerator('Could not load permissions'),
			)
				.map(result => result.fetchAll() as StoredMemberPermissions[])
				.flatMap(existingRoles =>
					asyncRight(
						req.mysqlxSession.startTransaction(),
						errorGenerator('Could not save permissions'),
					)
						.tap(() =>
							req.mysqlx
								.getCollection<StoredMemberPermissions>('UserPermissions')
								.remove('accountID = :accountID')
								.bind('accountID', req.account.id)
								.execute(),
						)
						.tap(() =>
							AsyncEither.All([
								...simplifyInputs(req.body.newRoles)
									.filter(role => role.permissions.type === req.account.type)
									.map(newRole => {
										const existingRole = existingRoles.find(role =>
											areMembersTheSame(role.member)(newRole.member),
										);
										const roleWithStoredInformation = {
											...existingRole,
											...newRole,
											memberGrade:
												newRole.memberGrade ?? existingRole?.memberGrade,
											memberName:
												newRole.memberName ?? existingRole?.memberName,
										};

										return backend
											.getMember(req.account)(newRole.member)
											.map<api.member.permissions.PermissionInformation>(
												member => ({
													...roleWithStoredInformation,
													memberGrade: member.memberRank,
													memberName: getMemberName(member),
												}),
											)
											.leftFlatMap(error =>
												error.type === 'OTHER' && error.code === 404
													? Either.right<
															ServerError,
															api.member.permissions.PermissionInformation
													  >(roleWithStoredInformation)
													: Either.left(error),
											)
											.flatMap(role =>
												backend.setPermissions(req.account)(role.member)(
													role.permissions,
													role.memberGrade && role.memberName
														? {
																memberGrade: role.memberGrade,
																memberName: role.memberName,
														  }
														: undefined,
												),
											);
									}),
							]),
						)
						.tap(() => req.mysqlxSession.commit())
						.leftTap(() => req.mysqlxSession.rollback()),
				)
				.map(destroy)
				.map(wrapper),
		),
	);

export default withBackends(func, getCombinedPAMBackend());
