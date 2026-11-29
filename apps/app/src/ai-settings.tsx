import { useEffect, useRef, useState } from 'react'
import { Badge, Button, Input, SegmentGroup, Toggle, Icon } from '@stepdoc/ui'
import type { AiSettings } from '@stepdoc/schema/ai'
import { AiClient } from '@stepdoc/storage/ai'
import { SettingsNav } from './settings-nav'
import { hostedConfig } from './hosted-config'
import { useHostedSession } from './hosted-session'
import { useActivity } from './activity'
import './settings.css'
import './ai-settings.css'

const empty: AiSettings = {
  enabled: false,
  provider: 'anthropic',
  model: '',
  hasKey: false,
  version: 0,
}
export function AiSettingsPage() {
  const [config] = useState(hostedConfig)
  const hosted = useHostedSession()
  const owner = hosted?.session.member.role === 'owner' && hosted.active
  const [saved, setSaved] = useState(empty),
    [draft, setDraft] = useState(empty)
  const [key, setKey] = useState(''),
    [removeKey, setRemoveKey] = useState(false),
    [busy, setBusy] = useState(false),
    [feedback, setFeedback] = useState('')
  const job = useRef<AbortController | null>(null)
  const announce = useActivity()
  const inform = (message: string) => {
    setFeedback(message)
    announce(message)
  }
  const refresh = async () => {
    if (!config || !owner) return
    const operation = new AbortController()
    job.current?.abort()
    job.current = operation
    setBusy(true)
    try {
      const value = await new AiClient(config.api).settings(operation.signal)
      if (!operation.signal.aborted) {
        setSaved(value)
        setDraft(value)
        setKey('')
        setRemoveKey(false)
        setFeedback('Settings loaded.')
      }
    } catch {
      if (!operation.signal.aborted)
        inform(
          'Settings could not be loaded. Retry when the server is available.',
        )
    } finally {
      if (job.current === operation) {
        job.current = null
        setBusy(false)
      }
    }
  }
  useEffect(() => {
    void refresh()
    return () => job.current?.abort()
  }, [config?.api, owner])
  return (
    <div className="settings-layout">
      <SettingsNav current="ai" />
      <div className="devices-workspace">
        <header className="devices-heading">
          <div>
            <h1>AI providers</h1>
            <p>
              Optional text suggestions. Nothing is sent until you request a
              review.
            </p>
          </div>
        </header>
        <main id="main" tabIndex={-1} className="ai-settings-main">
          {!config || !owner ? (
            <section className="devices-card">
              <h2>
                {config
                  ? 'Owner access required'
                  : 'Connect to your own server'}
              </h2>
              <p>
                {config
                  ? 'Only workspace owners can change provider settings. Editors can request suggestions when AI is enabled.'
                  : 'Provider keys stay on your PHP, Cloudflare or Node server. Browser-only capture, local cleanup and exports remain available offline.'}
              </p>
            </section>
          ) : (
            <form
              className="devices-card ai-provider-card"
              onSubmit={async (e) => {
                e.preventDefault()
                if (busy) return
                const operation = new AbortController()
                job.current = operation
                setBusy(true)
                try {
                  const value = await new AiClient(config.api).save(
                    {
                      enabled: draft.enabled,
                      provider: draft.provider,
                      model: draft.model,
                      version: saved.version,
                      ...(['local', 'openai-compatible'].includes(
                        draft.provider,
                      )
                        ? { baseUrl: draft.baseUrl ?? '' }
                        : {}),
                      ...(removeKey
                        ? { apiKey: null }
                        : key
                          ? { apiKey: key }
                          : {}),
                    },
                    operation.signal,
                  )
                  if (!operation.signal.aborted) {
                    setSaved(value)
                    setDraft(value)
                    setKey('')
                    setRemoveKey(false)
                    inform('AI provider settings saved.')
                  }
                } catch {
                  if (!operation.signal.aborted)
                    inform(
                      'Settings were not saved. Check the model, endpoint and key, or reload after a concurrent change.',
                    )
                } finally {
                  if (job.current === operation) {
                    job.current = null
                    setBusy(false)
                  }
                }
              }}
            >
              <div className="ai-card-heading">
                <h2>AI provider</h2>
                <Badge dot={false}>
                  {saved.enabled ? 'Enabled' : 'Off by default'}
                </Badge>
              </div>
              <SegmentGroup
                controls="ai-provider-fields"
                hook="ai-settings-provider"
                disabled={busy}
                label="Provider"
                value={draft.provider}
                options={[
                  { value: 'anthropic', label: 'Anthropic' },
                  { value: 'openai', label: 'OpenAI' },
                  { value: 'openai-compatible', label: 'Compatible' },
                  { value: 'local', label: 'Local' },
                ]}
                onChange={(provider) => {
                  setDraft({ ...draft, provider, baseUrl: undefined })
                  setKey('')
                  setRemoveKey(false)
                }}
              />
              <Input
                label="Model"
                id="ai-provider-fields"
                data-sd="ai-settings-model"
                required
                value={draft.model}
                disabled={busy}
                maxLength={200}
                onChange={(e) => setDraft({ ...draft, model: e.target.value })}
              />
              {['local', 'openai-compatible'].includes(draft.provider) ? (
                <Input
                  label="API base URL"
                  data-sd="ai-settings-url"
                  required
                  value={draft.baseUrl ?? ''}
                  disabled={busy}
                  placeholder="http://127.0.0.1:11434/v1/"
                  onChange={(e) =>
                    setDraft({ ...draft, baseUrl: e.target.value })
                  }
                />
              ) : null}
              <Input
                label="API key"
                data-sd="ai-settings-key"
                type="password"
                autoComplete="new-password"
                value={key}
                disabled={busy}
                placeholder={
                  saved.hasKey && saved.provider === draft.provider
                    ? 'Key stored privately · leave blank to keep'
                    : 'Enter a provider key'
                }
                onChange={(e) => setKey(e.target.value)}
              />
              <label className="ai-toggle">
                <input
                  type="checkbox"
                  data-sd="ai-settings-remove-key"
                  checked={removeKey}
                  disabled={busy}
                  onChange={(e) => {
                    setRemoveKey(e.target.checked)
                    setKey('')
                  }}
                />
                Remove stored key
              </label>
              <label className="ai-toggle">
                <span>Enable AI suggestions</span>
                <Toggle
                  data-sd="ai-settings-enabled"
                  on={draft.enabled}
                  disabled={busy}
                  onChange={(enabled) => setDraft({ ...draft, enabled })}
                  aria-label="Enable AI suggestions"
                />
              </label>
              <div className="ai-toggle">
                <Icon name="ai-context" />
                <div>
                  <strong>Send DOM context only</strong>
                  <p>Screenshots never leave your storage.</p>
                </div>
                <Toggle
                  data-sd="ai-settings-text-only"
                  on
                  disabled
                  aria-label="Send DOM context only, always on"
                />
              </div>
              <p>
                Keys are encrypted on your server and are never returned here.
              </p>
              <div className="dialog-actions">
                <Button
                  kind="secondary"
                  data-sd="ai-settings-reload"
                  disabled={busy}
                  onClick={() => void refresh()}
                >
                  Reload settings
                </Button>
                <Button
                  type="submit"
                  data-sd="ai-settings-save"
                  disabled={busy}
                >
                  Save settings
                </Button>
              </div>
            </form>
          )}
          <p role="status" data-sd="ai-settings-status">
            {feedback}
          </p>
        </main>
      </div>
    </div>
  )
}
