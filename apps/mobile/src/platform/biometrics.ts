/**
 * Biometric gate (Face ID / Touch ID / fingerprint) in front of a stored
 * session. Web has no biometrics: `available()` is false so the flag is never
 * enabled there, and `authenticate()` always succeeds so a locked state can
 * never trap a browser user.
 */
import { Capacitor } from '@capacitor/core';
import {
  BiometricAuth,
  BiometryError,
  BiometryErrorType,
} from '@aparajita/capacitor-biometric-auth';

export interface Biometrics {
  available(): Promise<boolean>;
  /** Resolves true when the user passed the prompt, false when they cancelled or failed. */
  authenticate(reason?: string): Promise<boolean>;
}

export const UNLOCK_REASON = 'Unlock Allclear';

export function createBiometrics(
  isNative: () => boolean = () => Capacitor.isNativePlatform(),
): Biometrics {
  return {
    async available() {
      if (!isNative()) return false;
      try {
        const info = await BiometricAuth.checkBiometry();
        return info.isAvailable;
      } catch {
        return false;
      }
    },
    async authenticate(reason = UNLOCK_REASON) {
      if (!isNative()) return true;
      try {
        await BiometricAuth.authenticate({
          reason,
          cancelTitle: 'Cancel',
          allowDeviceCredential: true,
          iosFallbackTitle: 'Use passcode',
          androidTitle: reason,
          androidConfirmationRequired: false,
        });
        return true;
      } catch (e) {
        if (e instanceof BiometryError && e.code === BiometryErrorType.biometryNotAvailable) {
          // Biometrics vanished since sign-in (e.g. enrolment removed): do not lock the user out.
          return true;
        }
        return false;
      }
    },
  };
}
