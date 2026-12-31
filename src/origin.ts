// Server addresses. This is the only file that names the previous address.

/** The loxovi API. Every request goes here (unless a custom address was saved). */
export const DEFAULT_ORIGIN = 'https://api.loxovi.ai';

/**
 * The API's previous address. The plugin never connects to it. It stays because:
 * - account folder names are a hash of it (accountOrigin); hashing the new
 *   address would put every recording into a second folder;
 * - the loxovi app only accepts pairing codes that carry it (pairingOrigin);
 * - this device's settings are saved with it, so going back to 0.6.2 keeps the
 *   same folder and a QR code the app accepts (savedOrigin, requestOrigin).
 *   A saved new address was therefore put there by hand; its folder is named
 *   after the new address and stays that way (folderOrigin in main.ts);
 * - notes written by 0.6.2 and earlier carry it in loxovi_origin (keptOrigin).
 */
const PREVIOUS_ORIGIN = 'https://api.claw-chip.com';

/** Both addresses are the same server with the same accounts; custom addresses are left alone. */
const stable = (origin: string) => origin === DEFAULT_ORIGIN ? PREVIOUS_ORIGIN : origin;

/** Address to connect to for a saved one. */
export const requestOrigin = (saved: string): string => saved === PREVIOUS_ORIGIN ? DEFAULT_ORIGIN : saved;

/** Address to save for the one in use; the reverse of requestOrigin. */
export const savedOrigin = stable;

/** Address that identifies the account in folder names. Must never change. */
export const accountOrigin = stable;

/** Address inside the pairing QR code. Can become the new one once all supported app versions accept it. */
export const pairingOrigin = stable;

/**
 * loxovi_origin for a note that already exists: its own value, so the address
 * change alone never rewrites a note or makes a new conflict copy. When the
 * property was removed or edited, the previous address is used, which gives
 * conflict copies the same name as before.
 */
export const keptOrigin = (incoming: string, existing: string | undefined): string =>
  incoming === DEFAULT_ORIGIN && existing !== DEFAULT_ORIGIN ? PREVIOUS_ORIGIN : incoming;
