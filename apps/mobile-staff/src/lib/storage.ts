import { Directory, File, Paths } from 'expo-file-system';

/**
 * The staff app's files on the device (documents folder, kept until the app is removed):
 * - session.json: who signed in last and the chosen shop, so the app opens offline;
 * - pack-<user>-<shop>.json: the downloaded jobs and stock;
 * - outbox.json: work not yet answered by the server (all users and shops; each item names its own);
 * - photos/: copies of the photos taken for jobs, until they are uploaded.
 * Writes go to a temporary file first and replace the old one, so a crash never leaves half a file.
 */

function file(name: string): File {
  return new File(Paths.document, name);
}

export function readText(name: string): string | null {
  try {
    const f = file(name);
    return f.exists ? f.textSync() : null;
  } catch {
    return null;
  }
}

export function writeText(name: string, text: string): void {
  const tmp = file(`${name}.tmp`);
  if (tmp.exists) tmp.delete();
  tmp.create();
  tmp.writeSync(text);
  tmp.moveSync(file(name), { overwrite: true });
}

export function removeFile(name: string): void {
  try {
    const f = file(name);
    if (f.exists) f.delete();
  } catch {
    // Already gone.
  }
}

export function readJson<T>(name: string): T | null {
  const text = readText(name);
  if (!text) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

export function writeJson(name: string, value: unknown): void {
  writeText(name, JSON.stringify(value));
}

export const packFile = (userId: string, tenantId: string) => `pack-${userId}-${tenantId}.json`;
export const OUTBOX_FILE = 'outbox.json';
export const SESSION_FILE = 'session.json';

function photosDir(): Directory {
  const d = new Directory(Paths.document, 'photos');
  if (!d.exists) d.create({ intermediates: true, idempotent: true });
  return d;
}

/** Copies a picked photo into the app's own folder, so it survives until it is uploaded. */
export function keepPhoto(sourceUri: string, clientUuid: string, extension: string): string {
  const dest = new File(photosDir(), `${clientUuid}.${extension}`);
  if (dest.exists) dest.delete();
  new File(sourceUri).copySync(dest);
  return dest.uri;
}

export function removePhoto(uri: string): void {
  try {
    const f = new File(uri);
    if (f.exists) f.delete();
  } catch {
    // Already gone.
  }
}

export function photoExists(uri: string): boolean {
  try {
    return new File(uri).exists;
  } catch {
    return false;
  }
}

/** Removes the photos folder (sign out, after the person agreed to drop unsent work). */
export function clearPhotos(): void {
  try {
    const d = new Directory(Paths.document, 'photos');
    if (d.exists) d.delete();
  } catch {
    // Nothing to clear.
  }
}

/** Removes every downloaded pack of the device (sign out). The outbox is handled by its owner. */
export function clearPacks(): void {
  try {
    for (const entry of Paths.document.list()) {
      if (entry instanceof File && /^pack-.*\.json$/.test(entry.name)) entry.delete();
    }
  } catch {
    // Nothing to clear.
  }
}
