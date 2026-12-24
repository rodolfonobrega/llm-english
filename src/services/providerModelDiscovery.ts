/**
 * Canonical reusable-provider & live model discovery helper.
 * Follows rodolfonobrega/design-system/guidelines/provider-standard.md.
 */

export type ProviderPreset =
  | 'gemini'
  | 'openai'
  | 'anthropic'
  | 'openrouter'
  | 'groq'
  | 'deepseek'
  | 'typesafe'
  | 'custom';

export interface ProviderConfig {
  id: string;
  name: string;
  preset: ProviderPreset;
  baseUrl: string;
  apiKey: string;
}

export interface LiveModelEntry {
  id: string;
  name: string;
  modality?: 'text' | 'decisions';
}

export interface LiveModelResult {
  provider: string;
  live: boolean;
  fetchedAt: number;
  models: LiveModelEntry[];
}

export const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models';

export const PROVIDER_DEFAULT_URLS: Readonly<Record<ProviderPreset, string>> = {
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai',
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  groq: 'https://api.groq.com/openai/v1',
  deepseek: 'https://api.deepseek.com/v1',
  typesafe: 'https://api.typesafe.ai',
  custom: '',
};

const VALID_ID = /^~?[a-zA-Z0-9][a-zA-Z0-9._:/+-]{0,199}$/;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export function isLocalBaseUrl(baseUrl: string): boolean {
  try {
    return LOCAL_HOSTS.has(new URL(baseUrl).hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function cleanModelId(rawId: unknown): string | null {
  if (typeof rawId !== 'string') return null;
  const cleaned = rawId.replace(/^models\//, '').trim();
  if (!cleaned || cleaned.startsWith('ft:') || !VALID_ID.test(cleaned)) return null;
  return cleaned;
}

function redactSecret(message: string, secret: string): string {
  const clean = secret.trim();
  return clean.length >= 4 ? message.split(clean).join('[redacted]') : message;
}

function dedupeAndSort(items: LiveModelEntry[]): LiveModelEntry[] {
  const map = new Map<string, LiveModelEntry>();
  for (const item of items) {
    if (!map.has(item.id)) map.set(item.id, item);
  }
  return [...map.values()].sort((a, b) => a.id.localeCompare(b.id, 'en'));
}

export async function fetchLiveProviderModels(
  provider: Pick<ProviderConfig, 'preset' | 'baseUrl' | 'apiKey'>,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal
): Promise<LiveModelResult> {
  const preset = provider.preset;
  const normalized = (provider.baseUrl || PROVIDER_DEFAULT_URLS[preset] || '').trim().replace(/\/+$/, '');
  const apiKey = (provider.apiKey || '').trim();
  const parsed = normalized ? new URL(normalized) : null;
  const host = parsed?.hostname.toLowerCase() || '';
  const local = host ? LOCAL_HOSTS.has(host) : false;

  const request = async (url: string, headers: Record<string, string> = {}) => {
    const response = await fetchImpl(url, {
      method: 'GET',
      headers: { Accept: 'application/json', ...headers },
      credentials: 'omit',
      redirect: 'error',
      signal,
    });
    if (!response.ok) {
      throw new Error(redactSecret(`Provider returned HTTP ${response.status}`, apiKey));
    }
    return response.json() as Promise<Record<string, unknown>>;
  };

  try {
    if (preset === 'openrouter' || host === 'openrouter.ai') {
      const models: LiveModelEntry[] = [];
      for (const modality of ['text', 'decisions'] as const) {
        const payload = await request(`${OPENROUTER_MODELS_URL}?output_modalities=${modality}`);
        const list = Array.isArray(payload.data) ? payload.data : [];
        for (const item of list as Array<Record<string, unknown>>) {
          const id = cleanModelId(item?.id);
          if (id) {
            models.push({ id, name: typeof item?.name === 'string' ? item.name : id, modality });
          }
        }
      }
      return { provider: 'openrouter', live: true, fetchedAt: Date.now(), models: dedupeAndSort(models) };
    }

    if (preset === 'typesafe' || host === 'api.typesafe.ai') {
      const payload = await request(`${OPENROUTER_MODELS_URL}?output_modalities=decisions`);
      const list = Array.isArray(payload.data) ? payload.data : [];
      const models: LiveModelEntry[] = [];
      for (const item of list as Array<Record<string, unknown>>) {
        const rawId = typeof item?.id === 'string' ? item.id : '';
        if (/^~?typesafe\//i.test(rawId)) {
          const id = cleanModelId(rawId.replace(/^~?typesafe\//i, ''));
          if (id) models.push({ id, name: id, modality: 'decisions' });
        }
      }
      return { provider: 'typesafe', live: true, fetchedAt: Date.now(), models: dedupeAndSort(models) };
    }

    if (!normalized) {
      throw new Error('Enter a provider base URL to load live models.');
    }

    if (preset === 'anthropic' || host === 'api.anthropic.com') {
      if (!apiKey) throw new Error('Enter an API key to load live models.');
      const payload = await request(`${normalized}/models?limit=100`, {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      });
      const list = Array.isArray(payload.data) ? payload.data : [];
      const models = (list as Array<Record<string, unknown>>)
        .map((item) => {
          const id = cleanModelId(item?.id);
          return id ? { id, name: typeof item?.display_name === 'string' ? item.display_name : id } : null;
        })
        .filter((item): item is LiveModelEntry => item !== null);
      return { provider: 'anthropic', live: true, fetchedAt: Date.now(), models: dedupeAndSort(models) };
    }

    if (preset === 'gemini' || host === 'generativelanguage.googleapis.com') {
      if (!apiKey) throw new Error('Enter an API key to load live models.');
      const isOpenAiCompat = /\/openai(?:\/|$)/.test(parsed?.pathname || '');
      const headers: Record<string, string> = isOpenAiCompat
        ? { Authorization: `Bearer ${apiKey}` }
        : { 'x-goog-api-key': apiKey };
      const payload = await request(`${normalized}/models`, headers);
      const dataList = Array.isArray(payload.data) ? payload.data : null;
      const modelsList = Array.isArray(payload.models) ? payload.models : null;
      const items = (dataList || modelsList || []) as Array<Record<string, unknown>>;
      const requireGen = Boolean(modelsList && !dataList);
      const models: LiveModelEntry[] = [];
      for (const item of items) {
        if (requireGen && Array.isArray(item?.supportedGenerationMethods) && !item.supportedGenerationMethods.includes('generateContent')) {
          continue;
        }
        const id = cleanModelId(item?.id ?? item?.name);
        if (id) {
          models.push({ id, name: typeof item?.displayName === 'string' ? item.displayName : id });
        }
      }
      return { provider: 'gemini', live: true, fetchedAt: Date.now(), models: dedupeAndSort(models) };
    }

    if (!apiKey && !local) {
      throw new Error('Enter an API key to load live models.');
    }
    const headers: Record<string, string> = apiKey && !local ? { Authorization: `Bearer ${apiKey}` } : {};
    const payload = await request(`${normalized}/models`, headers);
    const list = Array.isArray(payload.data) ? payload.data : [];
    const models = (list as Array<Record<string, unknown>>)
      .map((item) => {
        const id = cleanModelId(item?.id);
        return id ? { id, name: id } : null;
      })
      .filter((item): item is LiveModelEntry => item !== null);
    return { provider: preset || host || 'custom', live: true, fetchedAt: Date.now(), models: dedupeAndSort(models) };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // The original cause may contain credentials, so expose only the sanitized message.
    // eslint-disable-next-line preserve-caught-error
    throw new Error(redactSecret(message, apiKey));
  }
}
