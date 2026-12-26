/**
 * Copyright (C) 2026 Andrew Rioux and Glenn Rioux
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

import { validator } from 'auto-client-api';
import { NHQ, Validator } from 'common-lib';
import { CAPWATCHError, CAPWATCHModule, isFileDataValid } from '../ImportCAPWATCHFile';
import { convertCAPWATCHValidator } from './lib/validator';

const recordValidator = convertCAPWATCHValidator(
	validator<NHQ.Achievements>(Validator) as Validator<NHQ.Achievements>,
);

const achievements: CAPWATCHModule<NHQ.Achievements> = async function* (
	_backend,
	fileData,
	schema,
	_isORGIDValid,
	_trustedFile,
	_capidMap,
) {
	void _backend;
	void _isORGIDValid;
	void _trustedFile;
	void _capidMap;

	if (!isFileDataValid(recordValidator)(fileData)) {
		return yield {
			type: 'Result',
			error: CAPWATCHError.BADDATA,
		};
	}

	try {
		const collection = schema.getCollection<NHQ.Achievements>('NHQ_Achievements');

		if (!(await collection.existsInDatabase())) {
			await schema.createCollection('NHQ_Achievements');
		}

		await collection.remove('true').execute();

		let currentRecord = 0;
		for (const record of fileData) {
			await collection
				.add({
					AchvID: parseInt(record.AchvID.toString(), 10),
					Achv: record.Achv,
					FunctionalArea: record.FunctionalArea,
				})
				.execute();

			currentRecord++;
			if (currentRecord % 15 === 0) {
				yield {
					type: 'Update',
					currentRecord,
				};
			}
		}

		return yield {
			type: 'Result',
			error: CAPWATCHError.NONE,
		};
	} catch (e) {
		console.warn(e);
		return yield {
			type: 'Result',
			error: CAPWATCHError.INSERT,
		};
	}
};

export default achievements;
