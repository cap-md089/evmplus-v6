import {
	completeGoldsteinDownloadAfterDelay,
	getGoldsteinControls,
	GOLDSTEIN_ACKNOWLEDGEMENT,
	GOLDSTEIN_ATTESTATION_MESSAGE,
} from '../../pages/admin/pluggables/Reports';

describe('Goldstein report widget controls', () => {
	it('shows format links only when idle', () => {
		expect(getGoldsteinControls(false, false)).toEqual({
			enableFormatLinks: true,
			showGenerating: false,
		});
		expect(getGoldsteinControls(true, false)).toEqual({
			enableFormatLinks: false,
			showGenerating: true,
		});
		expect(getGoldsteinControls(false, true)).toEqual({
			enableFormatLinks: false,
			showGenerating: false,
		});
	});

	it('resets the prepared download after 200 milliseconds', () => {
		jest.useFakeTimers();
		const complete = jest.fn();

		completeGoldsteinDownloadAfterDelay(complete);
		jest.advanceTimersByTime(199);
		expect(complete).not.toHaveBeenCalled();
		jest.advanceTimersByTime(1);
		expect(complete).toHaveBeenCalledTimes(1);

		jest.useRealTimers();
	});

	it('provides the full disclaimer and acknowledgement', () => {
		expect(GOLDSTEIN_ATTESTATION_MESSAGE).toHaveLength(6);
		expect(GOLDSTEIN_ATTESTATION_MESSAGE[0]).toContain(
			'Maryland Goldstein Tax Subtraction Modification Program',
		);
		expect(GOLDSTEIN_ACKNOWLEDGEMENT).toEqual(
			'I understand that automatically generated information may contain errors. I accept responsibility for verifying its accuracy before use and acknowledge the limitations of liability stated above.',
		);
	});
});
