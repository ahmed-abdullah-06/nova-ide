/**
 * The settings of the providers (spec §11.4).
 *
 * The settings are stored as plain JSON in the user data directory — the
 * same approach the recent workspaces use. SQLite is not needed: the data
 * is a handful of small records, and the whole file can be read, checked
 * and written atomically.
 *
 * The file never contains a plaintext key: the key is encrypted with the
 * operating system (see `credentials.ts`) and only the main process can
 * decrypt it.
 */
import { app } from 'electron';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { DEFAULT_OLLAMA_URL, isLoopbackUrl, normalizeBaseUrl, providerOrigin } from './urlPolicy';
import { readJsonWithBackup } from '../config/corruptRecovery';

/** The default address of the OpenAI compatible service. */
export const DEFAULT_OPENAI_URL = 'https://api.openai.com/v1';

/** The name of the settings file in the user data directory. */
const SETTINGS_FILE_NAME = 'providers.json';

/** The settings of one provider. */
export interface ProviderSettings {
  /** The id of the provider. */
  id: string;
  /** False when the user switched the provider off. */
  enabled: boolean;
  /** The address of the service. */
  baseUrl: string;
  /**
   * The encrypted API key (base64) — the main process is the only one
   * that can decrypt it, and it never leaves the process.
   */
  encryptedKey: string | null;
  /**
   * True when the user confirmed an address outside the local machine.
   */
  remoteConfirmed: boolean;
  /** Exact origin (scheme+host+port) confirmed by the main process. */
  remoteConfirmedOrigin: string | null;
  /**
   * Legacy/changed remote URL that needs one-time main-process confirmation
   * before key-bearing requests may be sent.
   */
  remoteConfirmationRequired: boolean;
}

/** The settings of every known provider. */
export interface ProviderSettingsFile {
  version: 1;
  providers: ProviderSettings[];
}

/**
 * The settings a provider starts with.
 *
 * A cloud provider starts disabled: it is only usable after the user
 * added a key and switched it on (spec §11.4).
 */
export function defaultProviderSettings(id: string): ProviderSettings {
  const local = id === 'ollama';
  return {
    id,
    enabled: local,
    baseUrl: local ? DEFAULT_OLLAMA_URL : DEFAULT_OPENAI_URL,
    encryptedKey: null,
    remoteConfirmed: false,
    remoteConfirmedOrigin: null,
    remoteConfirmationRequired: false,
  };
}

export class ProviderSettingsStore {
  private cache: Map<string, ProviderSettings> | null = null;

  /** The path of the settings file. */
  private get filePath(): string {
    return path.join(app.getPath('userData'), SETTINGS_FILE_NAME);
  }

  /** The settings of every provider (loaded from disk on first use). */
  async load(): Promise<Map<string, ProviderSettings>> {
    if (this.cache !== null) {
      return this.cache;
    }
    const recovered = await readJsonWithBackup(
      this.filePath,
      'providers',
      sanitizeSettings,
      new Map<string, ProviderSettings>(),
      'provider settings',
    );
    this.cache = recovered.value;
    return this.cache;
  }

  /** The settings of one provider (null when it is unknown). */
  async get(id: string): Promise<ProviderSettings | null> {
    const settings = await this.load();
    return settings.get(id) ?? null;
  }

  /** Stores the settings of one provider and writes the file. */
  async set(settings: ProviderSettings): Promise<void> {
    const current = await this.load();
    current.set(settings.id, { ...settings });
    await this.save(current);
  }

  /** Removes the settings of one provider. */
  async remove(id: string): Promise<void> {
    const current = await this.load();
    current.delete(id);
    await this.save(current);
  }

  /** Writes the settings to disk. */
  private async save(settings: Map<string, ProviderSettings>): Promise<void> {
    const file: ProviderSettingsFile = {
      version: 1,
      providers: [...settings.values()],
    };
    try {
      await fs.mkdir(path.dirname(this.filePath), { recursive: true });
      await fs.writeFile(this.filePath, JSON.stringify(file, null, 2), 'utf8');
      this.cache = settings;
    } catch (error) {
      console.error('[providers] could not write the provider settings', error);
    }
  }
}

/**
 * Accepts only well-formed settings (the file could be corrupted or
 * edited by hand).
 */
function sanitizeSettings(parsed: unknown): Map<string, ProviderSettings> {
  const settings = new Map<string, ProviderSettings>();
  if (typeof parsed !== 'object' || parsed === null) {
    return settings;
  }
  const providers = (parsed as { providers?: unknown }).providers;
  if (!Array.isArray(providers)) {
    return settings;
  }
  for (const entry of providers) {
    if (typeof entry !== 'object' || entry === null) {
      continue;
    }
    const record = entry as Partial<ProviderSettings> & {
      remoteConfirmedOrigin?: unknown;
      remoteConfirmationRequired?: unknown;
    };
    if (typeof record.id !== 'string' || record.id.length === 0) {
      continue;
    }
    const baseUrl = typeof record.baseUrl === 'string' ? normalizeBaseUrl(record.baseUrl) : '';
    const loopback = baseUrl.length > 0 ? isLoopbackUrl(baseUrl) : false;
    const storedOrigin =
      typeof record.remoteConfirmedOrigin === 'string' && record.remoteConfirmedOrigin.length > 0
        ? providerOrigin(record.remoteConfirmedOrigin)
        : null;
    const currentOrigin = baseUrl.length > 0 ? providerOrigin(baseUrl) : null;
    const legacyConfirmed = record.remoteConfirmed === true;
    const remoteConfirmationRequired =
      record.remoteConfirmationRequired === true ||
      (legacyConfirmed && !loopback);
    const remoteConfirmed =
      !remoteConfirmationRequired &&
      legacyConfirmed &&
      !loopback &&
      storedOrigin !== null &&
      currentOrigin !== null &&
      storedOrigin === currentOrigin;
    settings.set(record.id, {
      id: record.id,
      enabled: record.enabled !== false,
      baseUrl,
      encryptedKey:
        typeof record.encryptedKey === 'string' ? record.encryptedKey : null,
      remoteConfirmed,
      remoteConfirmedOrigin: remoteConfirmed ? storedOrigin : null,
      remoteConfirmationRequired,
    });
  }
  return settings;
}
