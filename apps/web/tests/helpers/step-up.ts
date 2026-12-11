import { fireEvent, screen, waitFor } from '@testing-library/react';
import { expect } from 'vitest';

import type { FetchRoute } from './fetch';

export const STEP_UP_PROOF = 'test-step-up-proof';

/**
 * Routes for the Control Plane step-up challenge and proof exchange.
 *
 * Add these alongside the routes that mock the protected mutation, then call
 * `completeStepUp()` after triggering the action.
 */
export function stepUpRoutes(): FetchRoute[] {
  return [
    {
      match: 'POST /api/control/v1/auth/step-up/start',
      respond: () => ({
        challenge_token: 'test-challenge-token',
        expires_in_seconds: 300,
      }),
    },
    {
      match: 'POST /api/control/v1/auth/step-up/verify',
      respond: () => ({
        proof: STEP_UP_PROOF,
        purpose: 'test',
        expires_in_seconds: 300,
      }),
    },
  ];
}

/**
 * Answer the authenticator prompt opened by a protected mutation.
 *
 * Other Control Plane forms also use one-time-code inputs, so target the
 * prompt by its stable id. The dialog stays mounted when closed; wait for the
 * native `open` attribute to clear rather than for the input to unmount.
 */
export async function completeStepUp() {
  const code = await waitFor(() => {
    const input = document.getElementById(
      'controlPlaneStepUpCode',
    ) as HTMLInputElement | null;

    if (!input) {
      throw new Error('The step-up prompt is not ready.');
    }

    return input;
  });

  const dialog = code.closest('dialog');
  expect(dialog).not.toBeNull();

  fireEvent.change(code, { target: { value: '123456' } });
  fireEvent.click(
    screen.getByRole('button', { name: 'Verify and continue' }),
  );

  await waitFor(() => {
    expect(dialog?.hasAttribute('open')).toBe(false);
  });
}
