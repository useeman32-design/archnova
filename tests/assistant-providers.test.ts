import { afterEach, describe, expect, it, vi } from 'vitest'
import { createProjectFromForm } from '@/lib/projectFactory'
import { defaultNewProjectForm } from '@/lib/defaultForm'
import { requestAssistantPlan, testAssistantConnection, type AssistantProvider } from '@/services/groqAssistant'

const contextFor = () => {
  const project = createProjectFromForm(defaultNewProjectForm())
  return { project, rooms: [], placed: {}, ornaments: [], wallThicknesses: { exterior: 0.75, interior: 0.375 }, walls: [], units: project.plot.units }
}

afterEach(() => vi.unstubAllGlobals())

describe.each([
  { provider: 'gemini' as AssistantProvider, apiKey: 'AIza-test-key', model: 'gemini-2.5-flash' },
  { provider: 'cloudflare' as AssistantProvider, apiKey: 'cf-test-token', accountId: 'cf-account-123', model: '@cf/openai/gpt-oss-20b' },
])('$provider assistant adapter', ({ provider, apiKey, accountId, model }) => {
  it('sends project context using the provider API and normalizes the result into an ArchNova plan', async () => {
    const planContent = JSON.stringify({ reply: 'I prepared a design suggestion.', actions: [] })
    const payload = provider === 'gemini'
      ? { responseId: 'gemini-test-id', modelVersion: model, candidates: [{ content: { parts: [{ text: planContent }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 31, candidatesTokenCount: 9, totalTokenCount: 40 } }
      : { id: 'cf-test-id', model, choices: [{ message: { content: planContent }, finish_reason: 'stop' }], usage: { prompt_tokens: 31, completion_tokens: 9, total_tokens: 40 } }
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    const plan = await requestAssistantPlan({ provider, apiKey, accountId, model, context: contextFor(), history: [], prompt: 'Tell me one concise design tip.' })

    expect(plan.reply).toBe('I prepared a design suggestion.')
    expect(fetchMock).toHaveBeenCalledOnce()
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    const body = JSON.parse(String(init.body))
    if (provider === 'gemini') {
      expect(url).toContain('/models/gemini-2.5-flash:generateContent')
      expect(new Headers(init.headers).get('x-goog-api-key')).toBe(apiKey)
      expect(body.systemInstruction.parts[0].text).toContain("ArchNova's design copilot")
      expect(body.contents.at(-1)).toMatchObject({ role: 'user', parts: [{ text: 'Tell me one concise design tip.' }] })
      expect(body.generationConfig.responseMimeType).toBe('application/json')
    } else {
      expect(url).toBe('/api/assistant-proxy/ai/v1/chat/completions')
      expect(new Headers(init.headers).get('Authorization')).toBe(`Bearer ${apiKey}`)
      expect(new Headers(init.headers).get('x-cloudflare-account-id')).toBe(accountId)
      expect(body.model).toBe(model)
      expect(body.response_format).toEqual({ type: 'json_object' })
    }
  })
})

describe('provider connection checks', () => {
  it('discovers Gemini text-generation models and selects an available model', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ models: [
      { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/embedding-001', supportedGenerationMethods: ['embedContent'] },
    ] }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(testAssistantConnection({ provider: 'gemini', apiKey: 'AIza-test-key', model: 'invalid-model' })).resolves.toEqual({
      models: ['gemini-2.5-flash'], selectedModel: 'gemini-2.5-flash',
    })
  })

  it('tests Cloudflare credentials with a small authenticated chat request', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: 'cf-test', choices: [{ message: { content: '{"connected":true}' }, finish_reason: 'stop' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(testAssistantConnection({ provider: 'cloudflare', apiKey: 'cf-token', accountId: 'cf-account', model: '@cf/openai/gpt-oss-20b' })).resolves.toEqual({
      models: ['@cf/openai/gpt-oss-20b'], selectedModel: '@cf/openai/gpt-oss-20b',
    })
    expect(fetchMock).toHaveBeenCalledOnce()
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/api/assistant-proxy/ai/v1/chat/completions')
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer cf-token')
    expect(new Headers(init.headers).get('x-cloudflare-account-id')).toBe('cf-account')
  })
})
