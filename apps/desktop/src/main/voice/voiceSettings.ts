/**
 * The settings of the voice assistant (spec §15.3, Milestone 8).
 *
 * The settings live in the main process. The renderer may read them and
 * change them through a validated channel — it can never inject a path or
 * an argument that bypasses the sanitizer here.
 *
 * The file is `voice-settings.json` in the user data directory. A value
 * that does not pass the sanitizer falls back to its default, so a hand
 * edited file cannot widen the risk.
 */
import { app } from 'electron';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { parsePushToTalkKey } from '../../shared/pushToTalk';
import { readJsonWithBackup } from '../config/corruptRecovery';
import {
  defaultVoiceSettings,
  MAX_PUSH_TO_TALK_CHARS,
  type SpeechEngine,
  type VoiceFileGrant,
  type VoiceSettings,
} from '../../shared/voice-types';

/** The name of the file in the user data directory. */
const SETTINGS_FILE_NAME = 'voice-settings.json';

/** The largest value of `maxRecordingSeconds` that is accepted. */
export const MAX_SETTING_SECONDS = 120;
/** The smallest value of `maxRecordingSeconds` that is accepted. */
export const MIN_SETTING_SECONDS = 5;

/** The engines that the settings accept. */
const ENGINES: readonly SpeechEngine[] = ['none', 'local', 'cloud'];

/** A string of bounded length (or the fallback). */
function boundedString(value: unknown, limit: number, fallback: string): string {
  return typeof value === 'string' && value.length <= limit ? value : fallback;
}

/** A finite number within a range (or the fallback). */
function boundedNumber(
  value: unknown,
  minimum: number,
  maximum: number,
  fallback: number,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(maximum, Math.max(minimum, value));
}

/** The arguments of the engine (bounded count and length). */
function boundedArgs(value: unknown, fallback: readonly string[]): string[] {
  if (!Array.isArray(value) || value.length > 16) {
    return [...fallback];
  }
  if (!value.every((entry) => typeof entry === 'string' && entry.length <= 512)) {
    return [...fallback];
  }
  return value.map((entry) => entry as string);
}

type StoredGrant = VoiceFileGrant & { path: string };

interface StoredVoiceSettings {
  enabled: boolean;
  engine: SpeechEngine;
  voice: string;
  rate: number;
  pushToTalkKey: string;
  engineGrant: StoredGrant | null;
  modelGrant: StoredGrant | null;
  /** Main-owned args template; renderer cannot set this. */
  engineArgs: string[];
  maxRecordingSeconds: number;
  readCodeBlocks: boolean;
  needsRepick: boolean;
}

const DEFAULT_ENGINE_ARGS = ['-m', '{model}', '-f', '-', '-nt'] as const;

function hasLegacyPaths(source: Record<string, unknown>): boolean {
  return (
    (typeof source.enginePath === 'string' && source.enginePath.length > 0) ||
    (typeof source.modelPath === 'string' && source.modelPath.length > 0)
  );
}

/** Legacy renderer input: paths or arguments. */
function hasLegacyInput(source: Record<string, unknown>): boolean {
  return hasLegacyPaths(source) || Array.isArray(source.engineArgs);
}

function isBoundedRawString(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.length <= limit;
}

function sanitizeGrant(input: unknown): StoredGrant | null {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return null;
  const value = input as Record<string, unknown>;
  if (!isBoundedRawString(value.id, 128) || value.id.length === 0) return null;
  if (!isBoundedRawString(value.label, 256) || value.label.length === 0) return null;
  if (!isBoundedRawString(value.path, 1024) || value.path.length === 0) return null;
  if (!path.isAbsolute(value.path)) return null;
  return { id: value.id, label: value.label, path: value.path };
}

function sanitizeStoredVoiceSettings(input: unknown): StoredVoiceSettings {
  const defaults = defaultVoiceSettings();
  if (typeof input !== 'object' || input === null) {
    return { ...defaults, engineGrant: null, modelGrant: null, engineArgs: [...DEFAULT_ENGINE_ARGS] };
  }
  const source = input as Record<string, unknown>;
  const engine = ENGINES.includes(source.engine as SpeechEngine)
    ? (source.engine as SpeechEngine)
    : defaults.engine;
  const pushToTalkKey = boundedString(
    source.pushToTalkKey,
    MAX_PUSH_TO_TALK_CHARS,
    defaults.pushToTalkKey,
  );
  const legacy = hasLegacyPaths(source);
  const engineArgs =
    process.env.NOVA_VERIFY === '1'
      ? boundedArgs(source.engineArgs, DEFAULT_ENGINE_ARGS)
      : [...DEFAULT_ENGINE_ARGS];
  return {
    enabled: source.enabled === true,
    engine,
    voice: boundedString(source.voice, 200, defaults.voice),
    rate: Math.round(boundedNumber(source.rate, 0.5, 2, defaults.rate) * 100) / 100,
    pushToTalkKey:
      parsePushToTalkKey(pushToTalkKey) !== null
        ? pushToTalkKey
        : defaults.pushToTalkKey,
    engineGrant: legacy ? null : sanitizeGrant(source.engineGrant),
    modelGrant: legacy ? null : sanitizeGrant(source.modelGrant),
    engineArgs,
    maxRecordingSeconds: Math.round(
      boundedNumber(
        source.maxRecordingSeconds,
        MIN_SETTING_SECONDS,
        MAX_SETTING_SECONDS,
        defaults.maxRecordingSeconds,
      ),
    ),
    readCodeBlocks: source.readCodeBlocks === true,
    needsRepick: legacy || source.needsRepick === true,
  };
}

/** The file wraps the settings in a `settings` object. */
function storedSettingsFromFile(input: unknown): StoredVoiceSettings {
  if (typeof input !== 'object' || input === null) {
    return sanitizeStoredVoiceSettings(input);
  }
  return sanitizeStoredVoiceSettings(
    (input as Record<string, unknown>).settings,
  );
}

function toPublicSettings(stored: StoredVoiceSettings): VoiceSettings {
  return {
    enabled: stored.enabled,
    engine: stored.engine,
    voice: stored.voice,
    rate: stored.rate,
    pushToTalkKey: stored.pushToTalkKey,
    engineGrant: stored.engineGrant
      ? { id: stored.engineGrant.id, label: stored.engineGrant.label }
      : null,
    modelGrant: stored.modelGrant
      ? { id: stored.modelGrant.id, label: stored.modelGrant.label }
      : null,
    maxRecordingSeconds: stored.maxRecordingSeconds,
    readCodeBlocks: stored.readCodeBlocks,
    needsRepick: stored.needsRepick,
  };
}

function sanitizePublicGrant(input: unknown): VoiceFileGrant | null {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return null;
  const value = input as Record<string, unknown>;
  if (!isBoundedRawString(value.id, 128) || value.id.length === 0) return null;
  if (!isBoundedRawString(value.label, 256) || value.label.length === 0) return null;
  if ('path' in value) return null;
  return { id: value.id, label: value.label };
}

export function sanitizeVoiceSettings(input: unknown): VoiceSettings {
  const defaults = defaultVoiceSettings();
  if (typeof input !== 'object' || input === null) return defaults;
  const source = input as Record<string, unknown>;
  const engine = ENGINES.includes(source.engine as SpeechEngine)
    ? (source.engine as SpeechEngine)
    : defaults.engine;
  const pushToTalkKey = boundedString(
    source.pushToTalkKey,
    MAX_PUSH_TO_TALK_CHARS,
    defaults.pushToTalkKey,
  );
  const legacy = hasLegacyInput(source);
  return {
    enabled: source.enabled === true,
    engine,
    voice: boundedString(source.voice, 200, defaults.voice),
    rate: Math.round(boundedNumber(source.rate, 0.5, 2, defaults.rate) * 100) / 100,
    pushToTalkKey:
      parsePushToTalkKey(pushToTalkKey) !== null ? pushToTalkKey : defaults.pushToTalkKey,
    engineGrant: legacy ? null : sanitizePublicGrant(source.engineGrant),
    modelGrant: legacy ? null : sanitizePublicGrant(source.modelGrant),
    maxRecordingSeconds: Math.round(
      boundedNumber(
        source.maxRecordingSeconds,
        MIN_SETTING_SECONDS,
        MAX_SETTING_SECONDS,
        defaults.maxRecordingSeconds,
      ),
    ),
    readCodeBlocks: source.readCodeBlocks === true,
    needsRepick: legacy || source.needsRepick === true,
  };
}

export function isUnsafeVoicePickBasename(filePath: string): boolean {
  return path.basename(filePath).startsWith('-');
}

export function createVoiceFileGrant(filePath: string): StoredGrant {
  const label = path.basename(filePath);
  return { id: randomUUID(), label, path: filePath };
}

export async function isExistingFile(pathValue: string): Promise<boolean> {
  try {
    const stats = await fs.stat(pathValue);
    return stats.isFile();
  } catch {
    return false;
  }
}

export function defaultEngineArgs(): readonly string[] {
  return DEFAULT_ENGINE_ARGS;
}

/** The store of the voice settings. */
export class VoiceSettingsStore {
  private cache: StoredVoiceSettings | null = null;

  /** The path of the file in the user data directory. */
  private get filePath(): string {
    return path.join(app.getPath('userData'), SETTINGS_FILE_NAME);
  }

  /** The settings (read from the disk on first use). */
  private async loadStored(): Promise<StoredVoiceSettings> {
    if (this.cache !== null) {
      return this.cache;
    }
    const recovered = await readJsonWithBackup(
      this.filePath,
      'settings',
      storedSettingsFromFile,
      sanitizeStoredVoiceSettings(defaultVoiceSettings()),
      'voice settings',
    );
    this.cache = recovered.value;
    return this.cache;
  }

  private async saveStored(next: StoredVoiceSettings): Promise<StoredVoiceSettings> {
    const file = { version: 2, settings: next };
    try {
      await fs.mkdir(path.dirname(this.filePath), { recursive: true });
      await fs.writeFile(this.filePath, JSON.stringify(file, null, 2), 'utf8');
      this.cache = next;
    } catch (error) {
      console.error(
        '[voice] could not write the voice settings',
        error instanceof Error ? error.message : 'unknown error',
      );
    }
    return next;
  }

  /** The settings that are stored right now (opaque grants only). */
  async get(): Promise<VoiceSettings> {
    return toPublicSettings(await this.loadStored());
  }

  async getStored(): Promise<StoredVoiceSettings> {
    return this.loadStored();
  }

  async save(input: unknown): Promise<VoiceSettings> {
    const current = await this.loadStored();
    const defaults = defaultVoiceSettings();
    if (typeof input !== 'object' || input === null) {
      return this.get();
    }
    const source = input as Record<string, unknown>;
    const engine = ENGINES.includes(source.engine as SpeechEngine)
      ? (source.engine as SpeechEngine)
      : defaults.engine;
    const pushToTalkKey = boundedString(
      source.pushToTalkKey,
      MAX_PUSH_TO_TALK_CHARS,
      defaults.pushToTalkKey,
    );
    const engineGrant = grantIdMatches(source.engineGrant, current.engineGrant)
      ? current.engineGrant
      : null;
    const modelGrant = grantIdMatches(source.modelGrant, current.modelGrant)
      ? current.modelGrant
      : null;
    const next: StoredVoiceSettings = {
      enabled: source.enabled === true,
      engine,
      voice: boundedString(source.voice, 200, defaults.voice),
      rate: Math.round(boundedNumber(source.rate, 0.5, 2, defaults.rate) * 100) / 100,
      pushToTalkKey:
        parsePushToTalkKey(pushToTalkKey) !== null
          ? pushToTalkKey
          : defaults.pushToTalkKey,
      engineGrant,
      modelGrant,
      // The args template belongs to the main process, not to the renderer:
      // saving settings must not discard a template that a trusted path
      // established (for example the verification engine).
      engineArgs: [...current.engineArgs],
      maxRecordingSeconds: Math.round(
        boundedNumber(
          source.maxRecordingSeconds,
          MIN_SETTING_SECONDS,
          MAX_SETTING_SECONDS,
          defaults.maxRecordingSeconds,
        ),
      ),
      readCodeBlocks: source.readCodeBlocks === true,
      needsRepick:
        hasLegacyInput(source) ||
        source.needsRepick === true ||
        (current.needsRepick && (engineGrant === null || modelGrant === null)),
    };
    return toPublicSettings(await this.saveStored(next));
  }

  async setGrant(kind: 'engine' | 'model', grant: StoredGrant): Promise<VoiceSettings> {
    const current = await this.loadStored();
    const next: StoredVoiceSettings = {
      ...current,
      engineGrant: kind === 'engine' ? grant : current.engineGrant,
      modelGrant: kind === 'model' ? grant : current.modelGrant,
    };
    next.needsRepick = next.engineGrant === null || next.modelGrant === null ? current.needsRepick : false;
    return toPublicSettings(await this.saveStored(next));
  }
}

function grantIdMatches(input: unknown, current: StoredGrant | null): boolean {
  if (current === null) return false;
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return false;
  const id = (input as Record<string, unknown>).id;
  return typeof id === 'string' && id === current.id;
}

export function resolveStoredGrantPath(
  settings: StoredVoiceSettings,
  kind: 'engine' | 'model',
): string | null {
  const grant = kind === 'engine' ? settings.engineGrant : settings.modelGrant;
  return grant?.path ?? null;
}
