/**
 * Create the CAPWATCH achievement lookup collection required by RPT 1069.
 *
 * Run from the repository root:
 *   docker compose -f docker-compose.dev.yml run --rm \
 *     -v "$PWD/scripts:/scripts:ro" mysqlsh \
 *     --file /scripts/create-goldstein-capwatch-collection.js
 */

var reportSchema = session.getCurrentSchema();

if (!reportSchema) {
	throw new Error('Select a schema before running this script');
}

var collectionName = 'NHQ_Achievements';
var schemaName = reportSchema.getName();
var collectionExists =
	session
		.sql(
			'SELECT 1 FROM INFORMATION_SCHEMA.TABLES ' +
				'WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? LIMIT 1',
		)
		.bind([schemaName, collectionName])
		.execute()
		.fetchOne() !== null;

if (collectionExists) {
	print(collectionName + ' already exists; no schema change was required.');
} else {
	reportSchema.createCollection(collectionName);
	print('Created ' + collectionName + '.');
}
