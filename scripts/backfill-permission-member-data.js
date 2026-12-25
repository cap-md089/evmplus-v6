/**
 * Populate display information on UserPermissions records for both active and inactive members.
 * Membership expiration is intentionally not used as a filter; all matching CAPWATCH records
 * are copied so removed members can retain their display information.
 *
 * Run with:
 *   mysqlsh --js --uri ... --schema=EventManagementv6 \
 *     --file scripts/backfill-permission-member-data.js
 */

var permissionSchema = session.getCurrentSchema();

if (!permissionSchema) {
	throw new Error('Select a schema with --schema before running this script');
}

var permissionSchemaName = permissionSchema.getName();

if (!/^[A-Za-z0-9_]+$/.test(permissionSchemaName)) {
	throw new Error('The selected schema name contains unsupported characters');
}

var escapedSchemaName = '`' + permissionSchemaName + '`';

session
	.sql(
		'UPDATE ' +
			escapedSchemaName +
			'.UserPermissions AS permissionRecord ' +
			'JOIN ' +
			escapedSchemaName +
			".NHQ_Member AS memberRecord " +
			"ON memberRecord.CAPID = CAST(JSON_UNQUOTE(JSON_EXTRACT(permissionRecord.doc, '$.member.id')) AS UNSIGNED) " +
			"SET permissionRecord.doc = JSON_SET(" +
			'permissionRecord.doc, ' +
			"'$.memberGrade', JSON_UNQUOTE(JSON_EXTRACT(memberRecord.doc, '$.Rank')), " +
			"'$.memberName', TRIM(CONCAT_WS(' ', " +
			"JSON_UNQUOTE(JSON_EXTRACT(memberRecord.doc, '$.NameFirst')), " +
			"JSON_UNQUOTE(JSON_EXTRACT(memberRecord.doc, '$.NameLast')), " +
			"JSON_UNQUOTE(JSON_EXTRACT(memberRecord.doc, '$.NameSuffix'))))" +
			') ' +
			"WHERE JSON_UNQUOTE(JSON_EXTRACT(permissionRecord.doc, '$.member.type')) = 'CAPNHQMember'",
	)
	.execute();

session
	.sql(
		'UPDATE ' +
			escapedSchemaName +
			'.UserPermissions AS permissionRecord ' +
			'JOIN ' +
			escapedSchemaName +
			".ProspectiveMembers AS memberRecord " +
			"ON JSON_UNQUOTE(JSON_EXTRACT(memberRecord.doc, '$.id')) = " +
			"JSON_UNQUOTE(JSON_EXTRACT(permissionRecord.doc, '$.member.id')) " +
			"SET permissionRecord.doc = JSON_SET(" +
			'permissionRecord.doc, ' +
			"'$.memberGrade', JSON_UNQUOTE(JSON_EXTRACT(memberRecord.doc, '$.memberRank')), " +
			"'$.memberName', TRIM(CONCAT_WS(' ', " +
			"JSON_UNQUOTE(JSON_EXTRACT(memberRecord.doc, '$.nameFirst')), " +
			"JSON_UNQUOTE(JSON_EXTRACT(memberRecord.doc, '$.nameLast')), " +
			"JSON_UNQUOTE(JSON_EXTRACT(memberRecord.doc, '$.nameSuffix'))))" +
			') ' +
			"WHERE JSON_UNQUOTE(JSON_EXTRACT(permissionRecord.doc, '$.member.type')) = 'CAPProspectiveMember' " +
			"AND COALESCE(JSON_UNQUOTE(JSON_EXTRACT(memberRecord.doc, '$.hasNHQReference')), 'false') = 'false'",
	)
	.execute();

print('Permission member display data has been backfilled.');
