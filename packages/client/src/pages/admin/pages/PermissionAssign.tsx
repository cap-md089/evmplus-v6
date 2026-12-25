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
	areMembersTheSame,
	AsyncEither,
	Either,
	getFullMemberName,
	getMemberName,
	hasPermission,
	Maybe,
	Member,
	MemberPermissions,
	MemberReference,
	parseStringMemberReference,
	stringifyMemberReference,
	toReference,
	Permissions,
	getDefaultMemberPermissions,
} from 'common-lib';
import * as React from 'react';
import Button from '../../../components/Button';
import { DialogueButtons } from '../../../components/dialogues/Dialogue';
import MemberSelectorButton from '../../../components/dialogues/MemberSelectorAsButton';
import SimpleForm, {
	Divider,
	Label,
	PermissionsEdit,
	TextBox,
	Title,
} from '../../../components/forms/SimpleForm';
import Loader from '../../../components/Loader';
import fetchApi from '../../../lib/apis';
import Page, { PageProps } from '../../Page';

interface PermissionAssignUIState {
	submitSuccess: boolean;
}

interface PermissionAssignLoadingState {
	state: 'LOADING';
}

interface PermissionAssignLoadedState {
	state: 'LOADED';

	membersWithPermissions: Array<
		api.member.permissions.PermissionInformation & {
			active: boolean;
			expiresSoon: boolean;
			name: string;
		}
	>;
	availableMembers: Member[];
}

interface PermissionAssignErrorState {
	state: 'ERROR';

	message: string;
}

type PermissionAssignState = PermissionAssignUIState &
	(PermissionAssignLoadingState | PermissionAssignLoadedState | PermissionAssignErrorState);

interface PermissionInformation {
	[key: string]: MemberPermissions;
}

const getStoredMemberName = (
	permission: api.member.permissions.PermissionInformation,
): string => {
	const storedName = [permission.memberGrade, permission.memberName].filter(Boolean).join(' ');

	return storedName || stringifyMemberReference(permission.member);
};

const isMemberActive = (member: Member): boolean => {
	const now = new Date();

	return (
		member.type !== 'CAPNHQMember' ||
		member.expirationDate >=
			Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
	);
};

const memberExpiresSoon = (member: Member): boolean =>
	member.type === 'CAPNHQMember' &&
	isMemberActive(member) &&
	member.expirationDate < Date.now() + 30 * 24 * 60 * 60 * 1000;

const expirationLegendStyle: React.CSSProperties = {
	border: '1px solid #ccc',
	padding: 8,
	marginBottom: 10,
	backgroundColor: '#fafafa',
	maxWidth: 500,
	lineHeight: 1.4,
};

export default class PermissionAssign extends Page<PageProps, PermissionAssignState> {
	public state: PermissionAssignState = {
		state: 'LOADING',
		submitSuccess: false,
	};

	public async componentDidMount(): Promise<void> {
		if (!this.props.member) {
			return;
		}

		if (
			!hasPermission('PermissionManagement')(Permissions.PermissionManagement.FULL)(
				this.props.member,
			)
		) {
			return;
		}

		const membersEither = await AsyncEither.All([
			fetchApi.member.memberList({}, {}),
			fetchApi.member.permissions.get({}, {}),
		]);

		if (Either.isLeft(membersEither)) {
			this.setState(prev => ({
				...prev,
				state: 'ERROR',
				message: membersEither.value.message,
			}));
			return;
		}

		const [availableMembers, permissions] = membersEither.value;

		const membersWithPermissions = permissions.map(perms => {
			const availableMember = availableMembers.find(areMembersTheSame(perms.member));

			return {
				...perms,
				active: !!availableMember && isMemberActive(availableMember),
				expiresSoon: !!availableMember && memberExpiresSoon(availableMember),
				name: availableMember
					? getFullMemberName(availableMember)
					: getStoredMemberName(perms),
			};
		});

		this.props.updateBreadCrumbs([
			{
				target: '/',
				text: 'Home',
			},
			{
				target: '/admin',
				text: 'Administration',
			},
			{
				target: '/admin/permissions',
				text: 'Permission Management',
			},
		]);

		this.props.updateSideNav([
			...membersWithPermissions.map(({ name }) => ({
				target: Title.GenerateID(name),
				text: name,
				type: 'Reference' as const,
			})),
			{
				target: 'bottom',
				text: 'Bottom',
				type: 'Reference',
			},
		]);

		this.setState(prev => ({
			...prev,

			state: 'LOADED',
			membersWithPermissions,
			availableMembers,
		}));
	}

	public render(): JSX.Element {
		if (!this.props.member) {
			return <h3>Please sign in</h3>;
		}

		if (
			!hasPermission('PermissionManagement')(Permissions.PermissionManagement.FULL)(
				this.props.member,
			)
		) {
			return <h3>You don't have permission to do that</h3>;
		}

		const state = this.state;

		if (state.state === 'LOADING') {
			return <Loader />;
		}

		if (state.state === 'ERROR') {
			return <div>{state.message}</div>;
		}

		const values: PermissionInformation = {};

		for (const member of state.membersWithPermissions) {
			values[`${stringifyMemberReference(member.member)}`] = member.permissions;
		}

		const children = state.membersWithPermissions.flatMap((value, index) => [
			<Title id={value.name} key={`${stringifyMemberReference(value.member)}-1`}>
				<span
					style={
						!value.active
							? { color: 'red' }
							: value.expiresSoon
							? { color: 'orange' }
							: undefined
					}
				>
					{value.name}
				</span>
			</Title>,
			<PermissionsEdit
				name={`${stringifyMemberReference(value.member)}`}
				key={`${stringifyMemberReference(value.member)}-2}`}
				index={index}
				account={this.props.account}
				fullWidth={true}
			/>,
			<TextBox key={`${stringifyMemberReference(value.member)}-3`}>
				<Button onClick={this.getRemover(value.member)} buttonType="primaryButton">
					Remove {value.name}
				</Button>
			</TextBox>,
		]);

		return (
			<>
				<div style={expirationLegendStyle}>
					Membership expiration colors: <span style={{ color: 'red' }}>Red</span> =
					Expired or no longer in the member database,{' '}
					<span style={{ color: 'orange' }}>Orange</span> = Expires within 30 days,
					Default color = Active membership.
				</div>
				<SimpleForm<PermissionInformation>
				onChange={this.handleChange}
				values={values}
				onSubmit={this.handleSubmit}
				successMessage={state.submitSuccess && 'Saved!'}
				submitInfo={{
					text: 'Save changes',
				}}
				children={[
					...children,
					<Divider key={children.length} />,
					<Label key={children.length + 1} />,
					<TextBox key={children.length + 2}>
						<MemberSelectorButton
							memberList={state.availableMembers.filter(
								mem =>
									!state.membersWithPermissions.some(permMember =>
										areMembersTheSame(permMember.member)(mem),
									),
							)}
							title="Select a member"
							displayButtons={DialogueButtons.OK_CANCEL}
							onMemberSelect={this.addMember}
						>
							<span id="bottom">
								{children.length === 0
									? 'Select a member'
									: 'Select another member'}
							</span>
						</MemberSelectorButton>
					</TextBox>,
				]}
				/>
			</>
		);
	}

	private handleChange = (values: PermissionInformation): void => {
		if (this.state.state !== 'LOADED') {
			return;
		}

		const membersWithPermissions: Array<
			{
				active: boolean;
				expiresSoon: boolean;
				name: string;
			} & api.member.permissions.PermissionInformation
		> = [];

		for (const memberIDString in values) {
			if (values.hasOwnProperty(memberIDString)) {
				const memberIDEither = parseStringMemberReference(memberIDString);

				if (Either.isRight(memberIDEither)) {
					const memberID = memberIDEither.value;

					const memberMaybe = Maybe.fromArray(
						this.state.availableMembers.filter(areMembersTheSame(memberID)),
					);
					const existingPermission = this.state.membersWithPermissions.find(
						permission => areMembersTheSame(permission.member)(memberID),
					);

					if (Maybe.isSome(memberMaybe)) {
						membersWithPermissions.push({
							member: memberID,
							active: isMemberActive(memberMaybe.value),
							expiresSoon: memberExpiresSoon(memberMaybe.value),
							memberGrade: memberMaybe.value.memberRank,
							memberName: getMemberName(memberMaybe.value),
							name: getFullMemberName(memberMaybe.value),
							permissions: values[memberIDString],
						});
					} else {
						membersWithPermissions.push({
							member: memberID,
							active: false,
							expiresSoon: false,
							memberGrade: existingPermission?.memberGrade,
							memberName: existingPermission?.memberName,
							name: existingPermission?.name ?? stringifyMemberReference(memberID),
							permissions: values[memberIDString],
						});
					}
				}
			}
		}

		this.setState(prev => ({
			...prev,

			state: 'LOADED',
			membersWithPermissions,
		}));
	};

	private addMember = (member: Member | null): void => {
		if (!member) {
			return;
		}

		this.setState(prev =>
			prev.state === 'LOADED'
				? {
						...prev,
						submitSuccess: false,
						membersWithPermissions: [
							...prev.membersWithPermissions,
							{
								member: toReference(member),
								active: isMemberActive(member),
								expiresSoon: memberExpiresSoon(member),
								memberGrade: member.memberRank,
								memberName: getMemberName(member),
								name: getFullMemberName(member),
								permissions: getDefaultMemberPermissions(this.props.account.type),
							},
						],
				  }
				: prev,
		);
	};

	private handleSubmit = async (): Promise<void> => {
		if (!this.props.member) {
			return;
		}

		if (this.state.state !== 'LOADED') {
			return;
		}

		const result = await fetchApi.member.permissions.set(
			{},
			{
				newRoles: this.state.membersWithPermissions.map(permission => ({
					member: permission.member,
					memberGrade: permission.memberGrade,
					memberName: permission.memberName,
					permissions: permission.permissions,
				})),
			},
		);

		if (Either.isRight(result)) {
			this.setState({
				submitSuccess: true,
			});
		} else {
			this.setState({
				submitSuccess: false,
			});
		}
	};

	private getRemover = (index: MemberReference) => () => {
		this.setState(prev =>
			prev.state === 'LOADED'
				? {
						...prev,
						membersWithPermissions: prev.membersWithPermissions.filter(
							mem => !areMembersTheSame(index)(mem.member),
						),
				  }
				: prev,
		);
	};
}
