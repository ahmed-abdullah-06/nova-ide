/**
 * The settings of the providers (spec §11.4).
 *
 * The panel shows every provider with its state and lets the user
 * switch it on, test the connection, add or remove the API key and
 * choose the default.
 *
 * The key is typed in a field that is cleared as soon as it is sent to
 * the main process — the renderer never keeps it and never gets it
 * back.
 */
import { useCallback, useEffect, useState } from 'react';
import type {
  ProviderDescriptor,
  ProviderStatus,
} from '../../../shared/ai-types';
import { Button, Input } from '../../components/ui';
export interface ProviderSettingsProps {
  /** The providers. */
  providers: ProviderDescriptor[];
  /** The state of the selected provider. */
  status: ProviderStatus | null;
  /** Re-reads the providers. */
  onRefresh: () => void;
  /**
   * Called when the provider settings changed.
   *
   * A different address can offer different models, so the Models section
   * re-reads its catalog without a restart.
   */
  onModelsChanged?: () => void;
}

/** The providers the application knows. */
const PROVIDER_NAMES: Record<string, string> = {
  ollama: 'Ollama (local)',
  'openai-compatible': 'OpenAI compatible (cloud)',
};

/** True when the address points at this machine. */
function isLoopback(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return (
      host === 'localhost' ||
      host === '::1' ||
      /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)
    );
  } catch {
    return false;
  }
}

export function ProviderSettings({
  providers,
  status,
  onRefresh,
  onModelsChanged,
}: ProviderSettingsProps): React.JSX.Element {
  const [key, setKey] = useState('');
  const [address, setAddress] = useState('');
  const [providerId, setProviderId] = useState<string>(
    providers[0]?.id ?? 'ollama',
  );
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Re-reads the providers and tells the Models section to refresh. */
  const handleRefresh = useCallback((): void => {
    onRefresh();
    onModelsChanged?.();
  }, [onModelsChanged, onRefresh]);

  /** The provider whose settings are shown. */
  const selected =
    providers.find((entry) => entry.id === providerId) ?? providers[0] ?? null;

  // The address of the selected provider is shown in the field.
  useEffect(() => {
    setAddress(selected?.baseUrl ?? '');
  }, [selected?.baseUrl]);

  const handleSaveAddress = useCallback(async (): Promise<void> => {
    const api = window.nova;
    if (!api || selected === null) {
      return;
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    const result = await api.ai.updateProvider(providerId, {
      baseUrl: address,
    });
    setBusy(false);
    if (result.ok) {
      setMessage(
        result.value.remoteConfirmationRequired
          ? 'Address saved. Confirm the remote origin in the main process before use.'
          : 'The address was saved.',
      );
      handleRefresh();
    } else {
      setError(result.error.message);
    }
  }, [address, handleRefresh, providerId, selected]);

  const handleToggle = useCallback(async (): Promise<void> => {
    const api = window.nova;
    if (!api || selected === null) {
      return;
    }
    setBusy(true);
    setError(null);
    const result = await api.ai.updateProvider(providerId, {
      enabled: !selected.enabled,
    });
    setBusy(false);
    if (result.ok) {
      handleRefresh();
    } else {
      setError(result.error.message);
    }
  }, [handleRefresh, providerId, selected]);

  const handleSaveKey = useCallback(async (): Promise<void> => {
    const api = window.nova;
    if (!api || key.trim().length === 0) {
      return;
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    // The key is sent once and the field is emptied right away.
    const result = await api.ai.setKey(providerId, key);
    setKey('');
    setBusy(false);
    if (result.ok) {
      setMessage('The key was stored (encrypted by the operating system).');
      handleRefresh();
    } else {
      setError(result.error.message);
    }
  }, [key, handleRefresh, providerId]);

  const handleClearKey = useCallback(async (): Promise<void> => {
    const api = window.nova;
    if (!api) {
      return;
    }
    setBusy(true);
    const result = await api.ai.clearKey(providerId);
    setBusy(false);
    if (result.ok) {
      setMessage('The key was removed.');
      handleRefresh();
    } else {
      setError(result.error.message);
    }
  }, [handleRefresh, providerId]);

  const handleTest = useCallback(async (): Promise<void> => {
    const api = window.nova;
    if (!api) {
      return;
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    const result = await api.ai.status(providerId);
    setBusy(false);
    if (result.ok && result.value.available) {
      setMessage('The provider answered.');
    } else if (result.ok) {
      setError(result.value.message ?? 'The provider is not available.');
    } else {
      setError(result.error.message);
    }
  }, [providerId]);

  const handleConfirmRemote = useCallback(async (): Promise<void> => {
    const api = window.nova;
    if (!api || selected === null) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    const result = await api.ai.confirmRemoteProvider(providerId);
    setBusy(false);
    if (result.ok) {
      setMessage(
        result.value.remoteConfirmed
          ? `Remote origin confirmed: ${result.value.remoteConfirmedOrigin ?? selected.baseUrl}`
          : 'Remote origin is not confirmed.',
      );
      handleRefresh();
    } else {
      setError(result.error.message);
    }
  }, [handleRefresh, providerId, selected]);

  return (
    <section className="ai-settings" aria-label="Provider settings">
      <h3 className="ai-settings__title">Configured providers</h3>

      <ul className="ai-settings__list">
        {providers.map((provider) => (
          <li key={provider.id} className="ai-settings__item">
            <button
              type="button"
              className={`ai-settings__provider${
                provider.id === providerId ? ' ai-settings__provider--active' : ''
              }`}
              onClick={() => setProviderId(provider.id)}
            >
              <span className="ai-settings__name">
                {PROVIDER_NAMES[provider.id] ?? provider.name}
              </span>
              <span
                className={`ai-badge ai-badge--${provider.kind}`}
                title={provider.kind === 'local' ? 'Runs on this machine' : 'Sends the request to an external service'}
              >
                {provider.kind === 'local' ? 'LOCAL' : 'CLOUD'}
              </span>
              {provider.blockedByLocalOnly ? (
                <span className="ai-settings__off">blocked by Local-only</span>
              ) : provider.enabled ? null : (
                <span className="ai-settings__off">off</span>
              )}
            </button>
            <span className="ai-settings__address">{provider.baseUrl}</span>
          </li>
        ))}
      </ul>

      <div className="ai-settings__row ai-settings__row--address">
        <Input
          className="ai-settings__address-input"
          placeholder="Address of the service"
          aria-label="Address of the service"
          value={address}
          disabled={busy}
          onChange={(event) => setAddress(event.target.value)}
        />
        <Button
          size="sm"
          className="ai-settings__action"
          onClick={() => void handleSaveAddress()}
          disabled={busy}
        >
          Save address
        </Button>
        <Button
          size="sm"
          className="ai-settings__action"
          onClick={() => void handleToggle()}
          disabled={busy || selected === null}
        >
          {selected?.enabled === true ? 'Switch off' : 'Switch on'}
        </Button>
        <Button
          size="sm"
          className="ai-settings__action"
          onClick={() => void handleTest()}
          disabled={busy}
        >
          Test connection
        </Button>
      </div>

      {selected !== null && !isLoopback(selected.baseUrl) ? (
        <div className="ai-settings__confirm">
          <p className="ai-settings__off">
            {selected.remoteConfirmationRequired
              ? `Remote origin ${selected.remoteConfirmedOrigin ?? selected.baseUrl} is not confirmed. Confirmation is required in the main process before any key-bearing request is sent.`
              : `Remote origin confirmed: ${selected.remoteConfirmedOrigin ?? selected.baseUrl}`}
          </p>
          <Button
            size="sm"
            className="ai-settings__action"
            onClick={() => void handleConfirmRemote()}
            disabled={busy}
          >
            Confirm remote origin
          </Button>
        </div>
      ) : null}

      {selected?.blockedByLocalOnly === true ? (
        <p className="ai-settings__off">
          Local-only is on: this address is not on this machine. Turn
          Local-only off in Settings &gt; Privacy to use an address that is
          not on this machine.
        </p>
      ) : null}

      <div className="ai-settings__row">
        {selected?.kind === 'cloud' || selected?.hasKey === true ? (
          <>
            <Input
              type="password"
              className="ai-settings__key"
              placeholder="API key"
              aria-label="API key"
              autoComplete="off"
              value={key}
              disabled={busy}
              onChange={(event) => setKey(event.target.value)}
            />
            <Button
              size="sm"
              className="ai-settings__action"
              onClick={() => void handleSaveKey()}
              disabled={busy || key.trim().length === 0}
            >
              Save key
            </Button>
            <Button
              size="sm"
              className="ai-settings__action"
              onClick={() => void handleClearKey()}
              disabled={busy}
            >
              Remove key
            </Button>
          </>
        ) : null}
      </div>

      {message !== null ? (
        <p className="ai-settings__message" role="status">
          {message}
        </p>
      ) : null}
      {error !== null ? (
        <p className="ai-settings__error" role="alert">
          {error}
        </p>
      ) : null}
      {status !== null && !status.available && status.message !== null ? (
        <p className="ai-settings__error" role="status">
          {status.message}
        </p>
      ) : null}

    </section>
  );
}
