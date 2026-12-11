import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AssistantPanel } from '@/components/ai-assistant/AssistantPanel'
import { createProjectFromForm } from '@/lib/projectFactory'
import { defaultNewProjectForm } from '@/lib/defaultForm'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  sessionStorage.clear()
})

describe('large project clarification flow', () => {
  it('switches provider settings without mixing credentials between providers', () => {
    const project = createProjectFromForm(defaultNewProjectForm())
    render(<AssistantPanel
      open onClose={vi.fn()} project={project} rooms={[]} placed={{}} ornaments={[]}
      wallThicknesses={{ exterior: 0.75, interior: 0.375 }} walls={[]} units="ft" onApplyPlan={vi.fn()}
    />)
    fireEvent.click(screen.getByRole('button', { name: 'Groq settings' }))
    fireEvent.change(screen.getByLabelText('AI provider'), { target: { value: 'gemini' } })
    expect(screen.getByLabelText('Gemini API key')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Gemini API key'), { target: { value: 'AIza-example-secret-key-123' } })
    fireEvent.change(screen.getByLabelText('AI provider'), { target: { value: 'cloudflare' } })
    expect(screen.getByLabelText('Cloudflare API token')).toBeTruthy()
    expect((screen.getByLabelText('Cloudflare API token') as HTMLInputElement).value).toBe('')
    expect(screen.getByLabelText('Cloudflare Account ID')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('AI provider'), { target: { value: 'gemini' } })
    expect((screen.getByLabelText('Gemini API key') as HTMLInputElement).value).toBe('AIza-example-secret-key-123')
  })

  it('renders model clarification as selectable options with an Other text field', async () => {
    sessionStorage.setItem('archnova:groq-api-key', 'test-key')
    const project = createProjectFromForm(defaultNewProjectForm())
    const question = JSON.stringify({ reply: 'Which roof form should I use for the separate building?', actions: [] })
    const proposal = JSON.stringify({ reply: 'I prepared a separate block.', actions: [{ type: 'add_building', name: 'Studio Block', purpose: { category: 'commercial', use: 'studio' }, role: 'secondary', width: 24, length: 18, floorCount: 1, roof: 'mansard' }] })
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: question } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: proposal } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    render(<AssistantPanel
      open onClose={vi.fn()} project={project} rooms={[]} placed={{}} ornaments={[]}
      wallThicknesses={{ exterior: 0.75, interior: 0.375 }} walls={[]} units="ft" onApplyPlan={vi.fn()}
    />)

    fireEvent.change(screen.getByPlaceholderText('Describe a design change…'), { target: { value: 'Add another block with a different roof.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    expect(await screen.findByLabelText('Quick design clarification')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /^Other/ }))
    fireEvent.change(screen.getByLabelText(/Custom answer for Which roof form/), { target: { value: 'mansard' } })
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    const followUp = JSON.parse(String((fetchMock.mock.calls[1][1] as RequestInit).body))
    expect(followUp.messages.at(-1).content).toContain('Which roof form should I use for the separate building? mansard')
    expect(await screen.findByText(/Add separate secondary building “Studio Block”/)).toBeTruthy()
  })

  it('shows a room-layout preview before the user approves a new house plan', async () => {
    sessionStorage.setItem('archnova:groq-api-key', 'test-key')
    const project = createProjectFromForm(defaultNewProjectForm())
    const responseContent = JSON.stringify({ reply: 'I prepared a compact layout.', plot: { width: 50, length: 40, units: 'ft' }, actions: [{ type: 'create_house', replaceExisting: true, rooms: [
      { name: 'Living Room', category: 'living', width: 12, length: 10, x: 2, y: 2 },
      { name: 'Kitchen', category: 'kitchen', width: 10, length: 10, x: 14, y: 2 },
    ] }] })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content: responseContent } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } })))
    render(<AssistantPanel
      open onClose={vi.fn()} project={project} rooms={[]} placed={{}} ornaments={[]}
      wallThicknesses={{ exterior: 0.75, interior: 0.375 }} walls={[]} units="ft" onApplyPlan={vi.fn()}
    />)
    fireEvent.change(screen.getByPlaceholderText('Describe a design change…'), { target: { value: 'Create a house with the kitchen east of the living room.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    const preview = await screen.findByRole('img', { name: 'Proposed room layout preview' })
    expect(preview.querySelectorAll('rect')).toHaveLength(3)
    expect(screen.getByText(/Review proposed edits/)).toBeTruthy()
  })

  it('collects building, storey, site-element and plot choices before requesting a proposal', async () => {
    sessionStorage.setItem('archnova:groq-api-key', 'test-key')
    const project = createProjectFromForm(defaultNewProjectForm())
    const responseContent = JSON.stringify({
      reply: 'I prepared the separate-block proposal.', assumptions: [], unsupported: [],
      actions: [
        { type: 'add_building', name: 'Main Hospital', purpose: { category: 'institutional', use: 'main hospital', description: null }, role: 'secondary', width: 30, length: 26, floorCount: 2, roof: 'pitched-gable', x: null, y: null, rotationDegrees: null },
        { type: 'add_building', name: 'Surgery Block', purpose: { category: 'institutional', use: 'surgery block', description: null }, role: 'secondary', width: 22, length: 18, floorCount: 2, roof: 'hip', x: null, y: null, rotationDegrees: null },
        { type: 'add_room', building: 'Main Hospital', floor: 1, room: { name: 'General Ward', category: 'other', width: 14, length: 12, x: null, y: null } },
        { type: 'add_room', building: 'Surgery Block', floor: 1, room: { name: 'Operating Suite', category: 'other', width: 12, length: 12, x: null, y: null } },
      ],
    })
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content: responseContent } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    render(<AssistantPanel
      open
      onClose={vi.fn()}
      project={project}
      rooms={[]}
      placed={{}}
      ornaments={[]}
      wallThicknesses={{ exterior: 0.75, interior: 0.375 }}
      walls={[]}
      units="ft"
      onApplyPlan={vi.fn()}
    />)

    fireEvent.change(screen.getByPlaceholderText('Describe a design change…'), { target: { value: 'Build a complete hospital on a random plot.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    expect(await screen.findByLabelText('Large project clarification')).toBeTruthy()
    expect(fetchMock).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: '2–3' }))
    fireEvent.change(screen.getByPlaceholderText(/Main hospital, surgery block/), { target: { value: 'Main hospital, surgery block, wards, administration' } })
    fireEvent.click(screen.getByRole('button', { name: '2 storeys' }))
    fireEvent.click(screen.getByLabelText('Parking'))
    fireEvent.click(screen.getByLabelText('Access roads'))
    fireEvent.click(screen.getByRole('button', { name: /Use current plot/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Continue to proposal' }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce())
    const body = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body))
    const submittedPrompt = body.messages.at(-1).content as string
    expect(submittedPrompt).toContain('[CONFIRMED PROJECT BRIEF]')
    expect(submittedPrompt).toContain('Main hospital, surgery block, wards, administration')
    expect(submittedPrompt).toContain('parking: include')
    expect(submittedPrompt).toContain('roads: include')
    expect(submittedPrompt).toContain('Use the current plot dimensions 50 × 50 ft')
    expect(await screen.findByText(/Review proposed edits/)).toBeTruthy()
    expect(screen.getByText(/Add separate secondary building “Surgery Block”/)).toBeTruthy()
  })
})
