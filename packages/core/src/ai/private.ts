import {
  aiProviderConfigSchema,
  aiSettingsSchema,
  aiSettingsWriteSchema,
  type AiProviderConfig,
} from '@stepdoc/schema/ai'
import { validateAiConfiguration } from './transport'
import { AiRewriteError } from './errors'

export interface SealedAi {
  version: number
  sealed: string
}
const bytes = new TextEncoder()
const aad = (workspace: string) =>
  bytes.encode('stepdoc:ai-settings@1:' + workspace)
async function key(secret: string) {
  if (!/^[a-f0-9]{64}$/.test(secret)) throw new AiRewriteError('invalid_config')
  const material = await crypto.subtle.importKey(
    'raw',
    bytes.encode(secret),
    'HKDF',
    false,
    ['deriveKey'],
  )
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: bytes.encode('stepdoc:ai@1'),
      info: bytes.encode('provider-settings'),
    },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}
export async function sealAi(
  config: AiProviderConfig,
  secret: string,
  workspace: string,
): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: aad(workspace) },
      await key(secret),
      bytes.encode(JSON.stringify(config)),
    ),
  )
  return [...iv, ...ciphertext]
    .map((n) => n.toString(16).padStart(2, '0'))
    .join('')
}
export async function openAi(
  row: SealedAi | undefined,
  secret: string,
  workspace: string,
): Promise<AiProviderConfig | undefined> {
  if (!row) return undefined
  try {
    if (
      !Number.isSafeInteger(row.version) ||
      row.version < 1 ||
      !/^[a-f0-9]{56,24000}$/.test(row.sealed) ||
      row.sealed.length % 2
    )
      throw new Error()
    const input = Uint8Array.from(row.sealed.match(/../g)!, (n) =>
      parseInt(n, 16),
    )
    const plain = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: input.slice(0, 12),
        additionalData: aad(workspace),
      },
      await key(secret),
      input.slice(12),
    )
    return aiProviderConfigSchema.parse(
      JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plain)),
    )
  } catch {
    throw new AiRewriteError('invalid_config')
  }
}
export function aiMetadata(config: AiProviderConfig | undefined, version = 0) {
  return aiSettingsSchema.parse(
    config
      ? {
          enabled: config.enabled,
          provider: config.provider,
          model: config.model,
          ...(config.baseUrl ? { baseUrl: config.baseUrl } : {}),
          hasKey: !!config.apiKey,
          version,
        }
      : {
          enabled: false,
          provider: 'anthropic',
          model: '',
          hasKey: false,
          version: 0,
        },
  )
}
export function updateAi(input: unknown, previous?: AiProviderConfig) {
  const { version, apiKey, ...config } = aiSettingsWriteSchema.parse(input)
  const same =
    previous?.provider === config.provider &&
    previous?.baseUrl === config.baseUrl
  const value = {
    ...config,
    ...(apiKey
      ? { apiKey }
      : apiKey === undefined && same && previous?.apiKey
        ? { apiKey: previous.apiKey }
        : {}),
  }
  validateAiConfiguration({
    ...value,
    ...(!value.enabled && !value.apiKey && value.provider !== 'local'
      ? { apiKey: 'validation-only' }
      : {}),
  })
  return { version, config: aiProviderConfigSchema.parse(value) }
}
