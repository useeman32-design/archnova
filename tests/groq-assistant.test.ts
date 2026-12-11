import { afterEach, describe, expect, it, vi } from 'vitest'
import { localSmallTalkReply, requestAssistantPlan, testGroqConnection, DEFAULT_GROQ_MODEL } from '@/services/groqAssistant'
import { createProjectFromForm } from '@/lib/projectFactory'
import { defaultNewProjectForm } from '@/lib/defaultForm'

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

describe('Groq assistant client', () => {
  it('answers simple greetings locally without spending Groq tokens', () => {
    expect(localSmallTalkReply('hello')).toMatch(/Hi!/)
    expect(localSmallTalkReply('Thanks!')).toMatch(/welcome/i)
    expect(localSmallTalkReply('Add a window to the kitchen')).toBeNull()
  })

  it('sends compact project context with a bounded completion budget', async () => {
    const streamedPlan = JSON.stringify({
      reply: 'I will add a study.',
      actions: [{ type: 'add_room', room: { name: 'Study', category: 'study', width: 10, length: 9, x: 2, y: 3 } }],
      unsupported: ['An upper floor needs a separate design workflow.'],
    })
    const chunks = [...streamedPlan].map((token) => `data: ${JSON.stringify({ choices: [{ delta: { content: token } }] })}\n`).join('')
    const completion = `data: ${JSON.stringify({ id: 'req-test', model: DEFAULT_GROQ_MODEL, choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 22, completion_tokens: 10, total_tokens: 32 } })}\n`
    const fetchMock = vi.fn().mockResolvedValue(new Response(`${chunks}${completion}data: [DONE]\n`, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }))
    vi.stubGlobal('fetch', fetchMock)
    const project = createProjectFromForm(defaultNewProjectForm())
    project.location = 'Lagos, Nigeria'
    const boundary = project.site?.boundary
    if (boundary) project.site = {
      ...project.site!,
      accessPoints: [{ id: 'entry', fromVertexId: boundary.vertices[0].id, toVertexId: boundary.vertices[1].id, fraction: 0.4, type: 'pedestrian' }],
      boundary: { ...boundary, edgeLabels: [{ fromVertexId: boundary.vertices[0].id, toVertexId: boundary.vertices[1].id, type: 'front', setback: 8 }] },
    }
    const progress = vi.fn()
    const debug = vi.fn()
    const plan = await requestAssistantPlan({
      apiKey: 'gsk-test-user-key', model: DEFAULT_GROQ_MODEL,
      context: { project, rooms: [], placed: {}, ornaments: [], wallThicknesses: { exterior: 0.75, interior: 0.375 }, walls: [], units: project.plot.units },
      history: [], prompt: 'Add a study to this project.', onProgress: progress, onDebug: debug,
    })
    expect(fetchMock).toHaveBeenCalledOnce()
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toContain('/chat/completions')
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer gsk-test-user-key')
    const body = JSON.parse(String(init.body))
    expect(body.stream).toBe(true)
    expect(body.max_completion_tokens).toBe(1400)
    expect(body.response_format).toBeUndefined()
    expect(JSON.stringify(body.messages).length).toBeLessThan(16000)
    expect(body.messages.some((message: { content: string }) => message.content.includes(project.name))).toBe(true)
    expect(body.messages[1].content).toContain('furnitureItems')
    expect(body.messages[1].content).toContain('single-hinged')
    expect(body.messages[1].content).toContain('roofForms')
    expect(body.messages[1].content).toContain('roofMaterialAssets')
    expect(body.messages[1].content).toContain('climateHint')
    expect(body.messages[1].content).toContain('Tropical humid West African')
    expect(body.messages[1].content).toContain('accessPoints')
    expect(body.messages[1].content).toContain('pedestrian')
    expect(body.messages[1].content).toContain('setback')
    expect(plan.actions).toEqual([{ type: 'add_room', room: { name: 'Study', category: 'study', width: 10, length: 9, x: 2, y: 3 } }])
    expect(plan.unsupported).toEqual(['An upper floor needs a separate design workflow.'])
    expect(progress).toHaveBeenCalledWith(expect.stringContaining('Groq is'))
    expect(debug).toHaveBeenCalledWith(expect.objectContaining({
      stage: 'initial.completion-metadata', status: 'success',
      details: expect.objectContaining({ responseId: 'req-test', model: DEFAULT_GROQ_MODEL, finishReason: 'stop', receivedDoneMarker: true, contentCharacters: streamedPlan.length, usage: { prompt_tokens: 22, completion_tokens: 10, total_tokens: 32 } }),
    }))
  })

  it('uses strict structured output and accepts a multi-block house with independent roofs and block-targeted rooms', async () => {
    const project = createProjectFromForm(defaultNewProjectForm())
    const content = JSON.stringify({ reply: 'I prepared two residential blocks.', assumptions: [], unsupported: [], actions: [
      { type: 'add_room', building: 'Block A', floor: 1, room: { name: 'Living Room', category: 'living', width: 12, length: 10, x: null, y: null } },
      { type: 'add_room', building: 'Block B', floor: 1, room: { name: 'Kitchen', category: 'kitchen', width: 10, length: 10, x: null, y: null } },
      { type: 'add_building', name: 'Block A', purpose: { category: 'residential', use: 'main residence', description: null }, role: 'secondary', width: 24, length: 20, floorCount: 1, roof: 'pitched-gable', x: null, y: null, rotationDegrees: null },
      { type: 'add_building', name: 'Block B', purpose: { category: 'residential', use: 'guest house', description: null }, role: 'service', width: 18, length: 16, floorCount: 1, roof: 'hip', x: null, y: null, rotationDegrees: null },
    ] })
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    const history = [{ role: 'user' as const, content: 'Earlier unrelated request: make the bedroom blue.' }]
    const plan = await requestAssistantPlan({
      apiKey: 'key', model: DEFAULT_GROQ_MODEL,
      context: { project, rooms: [], placed: {}, ornaments: [], wallThicknesses: { exterior: 0.75, interior: 0.375 }, walls: [], units: project.plot.units },
      history, prompt: 'Create a house with two separate blocks: a main residence and a guest house.',
    })
    const body = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body))
    expect(body.stream).toBe(false)
    expect(body.response_format).toMatchObject({ type: 'json_schema', json_schema: { strict: true, name: 'archnova_multi_building_plan' } })
    expect(body.response_format.json_schema.schema.properties.actions.items.anyOf).toHaveLength(5)
    expect(body.messages).toHaveLength(4)
    expect(body.messages.some((message: { content: string }) => message.content.includes('Earlier unrelated request'))).toBe(false)
    expect(body.max_completion_tokens).toBe(1700)
    expect(plan.actions.map((action) => action.type)).toEqual(['add_building', 'add_building', 'add_room', 'add_room'])
    expect(plan.actions).toMatchObject([
      { type: 'add_building', name: 'Block A', roof: 'pitched-gable' },
      { type: 'add_building', name: 'Block B', roof: 'hip' },
      { type: 'add_room', building: 'Block A', floor: 1, room: { name: 'Living Room' } },
      { type: 'add_room', building: 'Block B', floor: 1, room: { name: 'Kitchen' } },
    ])
    expect(plan.reply).toMatch(/multi-block proposal/i)
    expect(plan.unsupported).toBeUndefined()
  })

  it('repairs missing or repeated roof forms deterministically in multi-building plans', async () => {
    const project = createProjectFromForm(defaultNewProjectForm())
    const content = JSON.stringify({ reply: 'Two blocks.', actions: [
      { type: 'add_building', name: 'Block A', purpose: { category: 'residential', use: 'home' }, role: 'secondary', width: 20, length: 18, floorCount: 1, roof: 'hip' },
      { type: 'add_building', name: 'Block B', purpose: { category: 'residential', use: 'guest house' }, role: 'secondary', width: 16, length: 14, floorCount: 1, roof: 'hip' },
    ] })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } })))
    const plan = await requestAssistantPlan({
      apiKey: 'key', model: DEFAULT_GROQ_MODEL,
      context: { project, rooms: [], placed: {}, ornaments: [], wallThicknesses: { exterior: 0.75, interior: 0.375 }, walls: [], units: project.plot.units },
      history: [], prompt: 'Design a house with two separate buildings.',
    })
    const roofs = plan.actions.filter((action) => action.type === 'add_building').map((action) => action.type === 'add_building' && action.roof)
    expect(roofs).toEqual(['hip', 'flat'])
    expect(plan.assumptions?.join(' ')).toMatch(/roof forms were made explicit/i)
  })

  it('normalizes room, opening, and furniture operations targeted to a building floor', async () => {
    const project = createProjectFromForm(defaultNewProjectForm())
    const primary = project.buildings?.[0]
    if (!primary) throw new Error('Project factory should create a primary building.')
    project.buildings = [primary, {
      ...primary, id: 'block-a', name: 'Block A', role: 'secondary',
      floors: [{ id: 'block-ground', name: 'Ground Floor', level: 1, rooms: [] }, { id: 'block-upper', name: 'Level 2', level: 2, rooms: [] }],
      footprint: { id: 'block-outline', shape: 'rectangle', units: project.plot.units, status: 'defined', source: 'user-drawn', assumptions: [], vertices: [
        { id: 'a', x: 5, y: 5 }, { id: 'b', x: 25, y: 5 }, { id: 'c', x: 25, y: 25 }, { id: 'd', x: 5, y: 25 },
      ] },
    }]
    const content = JSON.stringify({ reply: 'I prepared the second-floor interior.', actions: [
      { type: 'add_room', building: 'Block A', floor: 2, room: { name: 'Bedroom', category: 'bedroom', width: 10, length: 10 } },
      { type: 'add_opening', building: 'Block A', floor: 2, room: 'Bedroom', kind: 'window', wall: 'north' },
      { type: 'add_furniture', building: 'block-a', floor: 2, room: 'Bedroom', item: 'bed', assetId: 'ph_model_vintage_day_bed' },
      { type: 'add_room', room: { name: 'Unassigned Room', category: 'study', width: 9, length: 9 } },
    ] })
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    const plan = await requestAssistantPlan({
      apiKey: 'key', model: DEFAULT_GROQ_MODEL,
      context: { project, rooms: [], placed: {}, ornaments: [], wallThicknesses: { exterior: 0.75, interior: 0.375 }, walls: [], units: project.plot.units },
      history: [], prompt: 'Add a bedroom, window, and bed to Block A level 2.',
    })
    const blockRequestBody = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body))
    expect(blockRequestBody.max_completion_tokens).toBe(1500)
    expect(blockRequestBody.messages[1].content).toContain('Block A')
    expect(plan.actions).toEqual([
      { type: 'add_room', building: 'Block A', floor: 2, room: { name: 'Bedroom', category: 'bedroom', width: 10, length: 10 } },
      { type: 'add_opening', room: 'Bedroom', building: 'Block A', floor: 2, kind: 'window', wall: 'north' },
      { type: 'add_furniture', room: 'Bedroom', building: 'block-a', floor: 2, item: 'bed', assetId: 'ph_model_vintage_day_bed' },
    ])
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(plan.unsupported?.join(' ')).toMatch(/must name the target building and floor/i)
  })

  it('retries a direct edit once when Groq replies conversationally without an operation', async () => {
    const project = createProjectFromForm(defaultNewProjectForm())
    const jsonResponse = (content: unknown) => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ reply: 'Sure, I can help add that.', actions: [] }))
      .mockResolvedValueOnce(jsonResponse({ reply: 'I prepared the study.', actions: [{ type: 'add_room', room: { name: 'Study', category: 'study', width: 10, length: 10 } }] }))
    vi.stubGlobal('fetch', fetchMock)
    const progress = vi.fn()
    const debug = vi.fn()
    const plan = await requestAssistantPlan({
      apiKey: 'secret-test-key', model: DEFAULT_GROQ_MODEL,
      context: { project, rooms: [], placed: {}, ornaments: [], wallThicknesses: { exterior: 0.75, interior: 0.375 }, walls: [], units: project.plot.units },
      history: [], prompt: 'Add a study room.', onProgress: progress, onDebug: debug,
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const recoveryBody = JSON.parse(String((fetchMock.mock.calls[1][1] as RequestInit).body))
    expect(recoveryBody.max_completion_tokens).toBe(900)
    expect(recoveryBody.messages.some((message: { content: string }) => message.content.includes('ACTION RECOVERY'))).toBe(true)
    expect(plan.actions).toEqual([{ type: 'add_room', room: { name: 'Study', category: 'study', width: 10, length: 10 } }])
    expect(progress).toHaveBeenCalledWith(expect.stringContaining('Retrying once'))
    expect(debug).toHaveBeenCalledWith(expect.objectContaining({ stage: 'initial.model-response', status: 'success', details: expect.objectContaining({ content: expect.stringContaining('Sure, I can help add that.') }) }))
    expect(debug).toHaveBeenCalledWith(expect.objectContaining({ stage: 'action-recovery.normalized-plan', status: 'success', details: expect.objectContaining({ outcome: 'proposal-ready' }) }))
    expect(debug).toHaveBeenCalledWith(expect.objectContaining({ stage: 'assistant.result', status: 'success', details: expect.objectContaining({ outcome: 'proposal-ready-after-retry' }) }))
    expect(JSON.stringify(debug.mock.calls)).not.toContain('secret-test-key')
  })

  it('recovers a usable operation from a response with one surplus trailing brace', async () => {
    const project = createProjectFromForm(defaultNewProjectForm())
    const content = '{"reply":"I prepared a gate proposal.","actions":[{"type":"add_site_item","kind":"gate","x":25,"y":25}]}}'
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    const plan = await requestAssistantPlan({
      apiKey: 'key', model: DEFAULT_GROQ_MODEL,
      context: { project, rooms: [], placed: {}, ornaments: [], wallThicknesses: { exterior: 0.75, interior: 0.375 }, walls: [], units: project.plot.units },
      history: [], prompt: 'Add a gate.',
    })
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(plan.actions).toEqual([{ type: 'add_site_item', kind: 'gate', x: 25, y: 25 }])
  })

  it('normalizes alternate siteItems output and aligns a requested gate with its fence', async () => {
    const project = createProjectFromForm(defaultNewProjectForm())
    const content = JSON.stringify({
      reply: 'I added the fence, gate, path, parking bay, and parked car.',
      actions: [
        { type: 'create_house', rooms: [{ name: 'Living Room', category: 'living', width: 16, length: 14 }] },
        'add_site_item',
      ],
      siteItems: [
        { kind: 'fence' }, { kind: 'gate', x: 25, y: 25 }, { kind: 'path' }, { kind: 'parking-bay' }, { kind: 'car' },
      ],
    })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } })))
    const plan = await requestAssistantPlan({
      apiKey: 'key', model: DEFAULT_GROQ_MODEL,
      context: { project, rooms: [], placed: {}, ornaments: [], wallThicknesses: { exterior: 0.75, interior: 0.375 }, walls: [], units: project.plot.units },
      history: [], prompt: 'Create a random house, fence the house and add a gate to the fence, a walking path, and a parked car.',
    })
    const siteActions = plan.actions.filter((action) => action.type === 'add_site_item')
    expect(plan.actions.some((action) => action.type === 'create_house')).toBe(true)
    expect(siteActions.map((action) => action.type === 'add_site_item' && action.kind)).toEqual(['fence', 'gate', 'path', 'parking-bay', 'car'])
    const fence = siteActions.find((action) => action.type === 'add_site_item' && action.kind === 'fence')
    const gate = siteActions.find((action) => action.type === 'add_site_item' && action.kind === 'gate')
    const parkingBay = siteActions.find((action) => action.type === 'add_site_item' && action.kind === 'parking-bay')
    expect(gate).toMatchObject({ x: fence?.type === 'add_site_item' ? fence.x : -1, y: fence?.type === 'add_site_item' ? fence.y : -1 })
    const unitFactor = project.plot.units === 'ft' ? 1 : 0.3048
    expect(parkingBay).toMatchObject({ width: 9 * unitFactor, length: 18 * unitFactor })
    expect(plan.assumptions?.join(' ')).toMatch(/aligned with the proposed fence/i)
    expect(plan.unsupported).toBeUndefined()
    expect(plan.reply).toMatch(/proposal for review/i)
  })

  it('converts plain-language clarification replies into a structured choice without a recovery call', async () => {
    const project = createProjectFromForm(defaultNewProjectForm())
    const content = 'Which roof form should I use for the secondary block?'
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    const plan = await requestAssistantPlan({
      apiKey: 'key', model: DEFAULT_GROQ_MODEL,
      context: { project, rooms: [], placed: {}, ornaments: [], wallThicknesses: { exterior: 0.75, interior: 0.375 }, walls: [], units: project.plot.units },
      history: [], prompt: 'Add a separate building with a different roof.',
    })
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(plan.actions).toEqual([])
    expect(plan.clarification?.questions[0].options.some((option) => option.value === 'hip')).toBe(true)
  })

  it('does not claim a project was cleared when no removal operation was returned', async () => {
    const project = createProjectFromForm(defaultNewProjectForm())
    const emptyPlan = JSON.stringify({ reply: 'Project cleared.', project: {}, actions: [] })
    const response = () => new Response(JSON.stringify({ choices: [{ message: { content: emptyPlan } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    const fetchMock = vi.fn().mockImplementation(response)
    vi.stubGlobal('fetch', fetchMock)
    const plan = await requestAssistantPlan({
      apiKey: 'key', model: DEFAULT_GROQ_MODEL,
      context: { project, rooms: [], placed: {}, ornaments: [], wallThicknesses: { exterior: 0.75, interior: 0.375 }, walls: [], units: project.plot.units },
      history: [], prompt: 'Clear this project.',
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(plan.actions).toEqual([])
    expect(plan.reply).toMatch(/have not cleared/i)
    expect(plan.reply).not.toMatch(/project cleared/i)
  })

  it('turns an assistant roof question into selectable choices including Other', async () => {
    const project = createProjectFromForm(defaultNewProjectForm())
    const question = { reply: 'Which roof form should the separate block use?', actions: [] }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(question) } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } })))
    const plan = await requestAssistantPlan({
      apiKey: 'key', model: DEFAULT_GROQ_MODEL,
      context: { project, rooms: [], placed: {}, ornaments: [], wallThicknesses: { exterior: 0.75, interior: 0.375 }, walls: [], units: project.plot.units },
      history: [], prompt: 'Add another block with a different roof.',
    })
    expect(plan.clarification?.questions[0].options.some((option) => option.value === 'hip')).toBe(true)
    expect(plan.clarification?.questions[0].options.some((option) => option.value === '__random__')).toBe(true)
    expect(plan.clarification?.questions[0].allowOther).toBe(true)
  })

  it('recovers once from malformed JSON on a direct design request', async () => {
    const project = createProjectFromForm(defaultNewProjectForm())
    const jsonResponse = (content: string) => new Response(JSON.stringify({ id: 'req-malformed', model: DEFAULT_GROQ_MODEL, choices: [{ message: { content }, finish_reason: 'stop' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse('{"reply":"I can add a study", "actions": ['))
      .mockResolvedValueOnce(jsonResponse(JSON.stringify({ reply: 'I prepared a study proposal.', actions: [{ type: 'add_room', room: { name: 'Study', category: 'study', width: 10, length: 10 } }] })))
    vi.stubGlobal('fetch', fetchMock)
    const debug = vi.fn()
    const plan = await requestAssistantPlan({
      apiKey: 'key', model: DEFAULT_GROQ_MODEL,
      context: { project, rooms: [], placed: {}, ornaments: [], wallThicknesses: { exterior: 0.75, interior: 0.375 }, walls: [], units: project.plot.units },
      history: [], prompt: 'Add a study room.', onDebug: debug,
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(plan.actions).toEqual([{ type: 'add_room', room: { name: 'Study', category: 'study', width: 10, length: 10 } }])
    expect(debug).toHaveBeenCalledWith(expect.objectContaining({ stage: 'initial.parse-failed', status: 'error' }))
    expect(debug).toHaveBeenCalledWith(expect.objectContaining({ stage: 'action-recovery.normalized-plan', status: 'success' }))
  })

  it('recovers from an empty HTTP 200 completion on a direct design request', async () => {
    const project = createProjectFromForm(defaultNewProjectForm())
    const recovery = new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ reply: 'I prepared a study proposal.', actions: [{ type: 'add_room', room: { name: 'Study', category: 'study', width: 10, length: 10 } }] }) } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response('', { status: 200, headers: { 'Content-Type': 'application/json' } })).mockResolvedValueOnce(recovery)
    vi.stubGlobal('fetch', fetchMock)
    const debug = vi.fn()
    const plan = await requestAssistantPlan({
      apiKey: 'key', model: DEFAULT_GROQ_MODEL,
      context: { project, rooms: [], placed: {}, ornaments: [], wallThicknesses: { exterior: 0.75, interior: 0.375 }, walls: [], units: project.plot.units },
      history: [], prompt: 'Add a study room.', onDebug: debug,
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(plan.actions).toHaveLength(1)
    expect(debug).toHaveBeenCalledWith(expect.objectContaining({ stage: 'initial.completion-metadata', status: 'warning', details: expect.objectContaining({ contentCharacters: 0 }) }))
  })

  it('normalizes a distinct multi-floor building placement as a separate site action', async () => {
    const project = createProjectFromForm(defaultNewProjectForm())
    const planText = JSON.stringify({
      reply: 'I will add the surgery block.',
      actions: [{ type: 'add_building', name: 'Surgery Block', purpose: { category: 'institutional', use: 'hospital surgery' }, role: 'secondary', width: 42, length: 30, floorCount: 3, roof: 'hip' }],
    })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content: planText } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } })))
    const plan = await requestAssistantPlan({
      apiKey: 'key', model: DEFAULT_GROQ_MODEL,
      context: { project, rooms: [], placed: {}, ornaments: [], wallThicknesses: { exterior: 0.75, interior: 0.375 }, walls: [], units: 'ft' },
      history: [], prompt: 'Add a separate hospital surgery block.',
    })
    expect(plan.actions).toEqual([{ type: 'add_building', name: 'Surgery Block', purpose: { category: 'institutional', use: 'hospital surgery' }, role: 'secondary', width: 42, length: 30, floorCount: 3, roof: 'hip' }])
    expect(plan.reply).toMatch(/distinct building footprint/i)
  })

  it('normalizes a room-by-room create_house response and uses room defaults for omitted dimensions', async () => {
    const project = createProjectFromForm(defaultNewProjectForm())
    const planText = JSON.stringify({
      reply: 'Created your home.',
      plot: { width: 50, length: 50, units: 'ft' },
      actions: [{ type: 'create_house', replaceExisting: true, rooms: [
        { name: 'Bedroom One', category: 'bedroom', width: 12, length: 12 },
        { name: 'Primary Bedroom', type: 'bedroom' },
        { name: 'Kitchen', category: 'kitchen', dimensions: { width: 12, length: 10 } },
      ] }],
    })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content: planText } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } })))
    const plan = await requestAssistantPlan({
      apiKey: 'key', model: DEFAULT_GROQ_MODEL,
      context: { project, rooms: [], placed: {}, ornaments: [], wallThicknesses: { exterior: 0.75, interior: 0.375 }, walls: [], units: 'ft' },
      history: [], prompt: 'Create a house with a 50 by 50 plot and at least two bedrooms and one kitchen.',
    })
    expect(plan.actions).toHaveLength(1)
    const housePlan = plan.actions[0]
    expect(housePlan).toMatchObject({ type: 'create_house', replaceExisting: true })
    if (housePlan.type !== 'create_house') throw new Error('Expected a house plan action.')
    expect(housePlan.rooms.map(({ name, category, width, length }) => ({ name, category, width, length }))).toEqual([
      { name: 'Bedroom One', category: 'bedroom', width: 12, length: 12 },
      { name: 'Primary Bedroom', category: 'bedroom', width: 12, length: 12 },
      { name: 'Kitchen', category: 'kitchen', width: 12, length: 10 },
    ])
    expect(housePlan.rooms.every((room) => Number.isFinite(room.x) && Number.isFinite(room.y))).toBe(true)
    expect(plan.assumptions).toContain('Room positions were arranged to keep the plan connected and compact and favor common room adjacencies; review this conceptual layout before applying.')
    expect(plan.plot).toEqual({ width: 50, length: 50, units: 'ft' })
    expect(plan.reply).toMatch(/proposal for review/i)
    expect(plan.reply).not.toMatch(/^Created/i)
    expect(plan.assumptions).toContain('Standard room dimensions were used for any room whose size was omitted.')
  })

  it('matches exact room counts while treating minimum counts as lower bounds', async () => {
    const project = createProjectFromForm(defaultNewProjectForm())
    const makePlan = (bedrooms: number) => JSON.stringify({
      reply: 'I prepared a house plan for review.',
      actions: [{ type: 'create_house', replaceExisting: true, rooms: Array.from({ length: bedrooms }, (_, index) => ({ name: `Bedroom ${index + 1}`, category: 'bedroom', width: 12, length: 12 })) }],
    })
    const plans = [makePlan(1), makePlan(3), makePlan(3)]
    const fetchMock = vi.fn().mockImplementation(() => new Response(JSON.stringify({ choices: [{ message: { content: plans.shift() } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    const request = (prompt: string) => requestAssistantPlan({
      apiKey: 'key', model: DEFAULT_GROQ_MODEL,
      context: { project, rooms: [], placed: {}, ornaments: [], wallThicknesses: { exterior: 0.75, interior: 0.375 }, walls: [], units: 'ft' },
      history: [], prompt,
    })

    const added = await request('Create a two-bedroom house on a 50 by 50 plot.')
    const trimmed = await request('Create a 2-bedroom house on a 50 by 50 plot.')
    const minimum = await request('Create a house with at least two bedrooms on a 50 by 50 plot.')
    const houseRooms = (plan: Awaited<ReturnType<typeof requestAssistantPlan>>) => {
      const house = plan.actions.find((action) => action.type === 'create_house')
      if (house?.type !== 'create_house') throw new Error('Expected a house plan action.')
      return house.rooms
    }
    expect(houseRooms(added)).toHaveLength(2)
    expect(added.assumptions?.some((item) => /Bedroom count was adjusted from 1 to 2/.test(item))).toBe(true)
    expect(houseRooms(trimmed)).toHaveLength(2)
    expect(trimmed.assumptions?.some((item) => /Bedroom count was adjusted from 3 to 2/.test(item))).toBe(true)
    expect(houseRooms(minimum)).toHaveLength(3)
    expect(minimum.assumptions?.some((item) => /Bedroom count/.test(item))).toBe(false)
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('preserves a valid model layout when the user specifies a room direction', async () => {
    const project = createProjectFromForm(defaultNewProjectForm())
    const content = JSON.stringify({ reply: 'I prepared the requested layout.', actions: [{ type: 'create_house', rooms: [
      { name: 'Living Room', category: 'living', width: 12, length: 10, x: 2, y: 2 },
      { name: 'Kitchen', category: 'kitchen', width: 10, length: 10, x: 14, y: 2 },
    ] }] })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } })))
    const plan = await requestAssistantPlan({
      apiKey: 'key', model: DEFAULT_GROQ_MODEL,
      context: { project, rooms: [], placed: {}, ornaments: [], wallThicknesses: { exterior: 0.75, interior: 0.375 }, walls: [], units: 'ft' },
      history: [], prompt: 'Create a house with the kitchen east of the living room.',
    })
    const house = plan.actions.find((action) => action.type === 'create_house')
    expect(house?.type).toBe('create_house')
    if (house?.type === 'create_house') expect(house.rooms.map(({ x, y }) => ({ x, y }))).toEqual([{ x: 2, y: 2 }, { x: 14, y: 2 }])
    expect(plan.assumptions).toBeUndefined()
  })

  it('retries an invalid house plan once without ever claiming it was created', async () => {
    const project = createProjectFromForm(defaultNewProjectForm())
    const planText = JSON.stringify({
      reply: 'Created your home.', plot: { width: 50, length: 50, units: 'ft' },
      actions: [{ type: 'create_house', rooms: [{ name: 'Unknown', category: 'invented-room', width: 12, length: 12 }] }],
    })
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content: planText } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    const plan = await requestAssistantPlan({
      apiKey: 'key', model: DEFAULT_GROQ_MODEL,
      context: { project, rooms: [], placed: {}, ornaments: [], wallThicknesses: { exterior: 0.75, interior: 0.375 }, walls: [], units: 'ft' },
      history: [], prompt: 'Create a house on a 50 by 50 plot.',
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(plan.actions).toEqual([])
    expect(plan.plot).toBeUndefined()
    expect(plan.reply).toMatch(/not created/i)
    expect(plan.unsupported?.join(' ')).toMatch(/create_house/i)
  })

  it('converts provider auth failures into a useful key error without exposing the key', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: { message: 'invalid key text' } }), { status: 401 }))
    vi.stubGlobal('fetch', fetchMock)
    const project = createProjectFromForm(defaultNewProjectForm())
    await expect(requestAssistantPlan({
      apiKey: 'secret-test-key', model: DEFAULT_GROQ_MODEL,
      context: { project, rooms: [], placed: {}, ornaments: [], wallThicknesses: { exterior: 0.75, interior: 0.375 }, walls: [], units: project.plot.units }, history: [], prompt: 'Make a plan',
    })).rejects.toThrow(/Groq rejected this API key/)
  })

  it('retries token-budget failures once with no history and a smaller project summary', async () => {
    const project = createProjectFromForm(defaultNewProjectForm())
    const success = new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ reply: 'Done.', actions: [] }) } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    const tooLarge = new Response(JSON.stringify({ error: { message: 'Request too large for model; requested 12406 tokens, TPM limit 8000' } }), { status: 400 })
    const fetchMock = vi.fn().mockResolvedValueOnce(tooLarge).mockResolvedValueOnce(success)
    vi.stubGlobal('fetch', fetchMock)
    await expect(requestAssistantPlan({
      apiKey: 'key', model: DEFAULT_GROQ_MODEL,
      context: { project, rooms: [], placed: {}, ornaments: [], wallThicknesses: { exterior: 0.75, interior: 0.375 }, walls: [], units: project.plot.units },
      history: [{ role: 'user', content: 'old' }, { role: 'assistant', content: 'old answer' }], prompt: 'Tell me one design tip.'
    })).resolves.toMatchObject({ reply: 'Done.' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const retryBody = JSON.parse(String((fetchMock.mock.calls[1][1] as RequestInit).body))
    expect(retryBody.max_completion_tokens).toBe(650)
    expect(retryBody.messages).toHaveLength(3)
  })

  it('does not mistake a tokens-per-minute 429 for a compact-context retry', async () => {
    vi.useFakeTimers()
    const limited = () => new Response(JSON.stringify({ error: { message: 'Rate limit reached on tokens per minute (TPM). Try again later.' } }), { status: 429, headers: { 'Retry-After': '0.001' } })
    const fetchMock = vi.fn().mockImplementation(limited)
    vi.stubGlobal('fetch', fetchMock)
    const project = createProjectFromForm(defaultNewProjectForm())
    const pending = requestAssistantPlan({
      apiKey: 'key', model: DEFAULT_GROQ_MODEL,
      context: { project, rooms: [], placed: {}, ornaments: [], wallThicknesses: { exterior: 0.75, interior: 0.375 }, walls: [], units: project.plot.units },
      history: [], prompt: 'Add a path near the entrance.',
    })
    const rejection = expect(pending).rejects.toThrow(/rate limit or quota/i)
    await vi.advanceTimersByTimeAsync(2)
    await vi.advanceTimersByTimeAsync(2)
    await rejection
    expect(fetchMock).toHaveBeenCalledTimes(3)
    for (const [, init] of fetchMock.mock.calls) {
      expect(JSON.parse(String((init as RequestInit).body)).max_completion_tokens).toBe(1400)
    }
  })

  it('waits for the provider-specified TPM reset time before retrying', async () => {
    vi.useFakeTimers()
    const project = createProjectFromForm(defaultNewProjectForm())
    const limited = new Response(JSON.stringify({ error: { message: 'Rate limit reached. Please try again in 11.4s.' } }), { status: 429 })
    const success = new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ reply: 'Done.', actions: [] }) } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    const fetchMock = vi.fn().mockResolvedValueOnce(limited).mockResolvedValueOnce(success)
    vi.stubGlobal('fetch', fetchMock)
    const pending = requestAssistantPlan({
      apiKey: 'key', model: DEFAULT_GROQ_MODEL,
      context: { project, rooms: [], placed: {}, ornaments: [], wallThicknesses: { exterior: 0.75, interior: 0.375 }, walls: [], units: project.plot.units },
      history: [], prompt: 'Tell me one design tip.',
    })
    await vi.advanceTimersByTimeAsync(11399)
    expect(fetchMock).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(2)
    await expect(pending).resolves.toMatchObject({ reply: 'Done.' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('retries transient rate limits twice and reports retry progress', async () => {
    vi.useFakeTimers()
    const success = new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ reply: 'Done.', actions: [] }) } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    const limited = () => new Response(JSON.stringify({ error: { message: 'rate_limit_exceeded' } }), { status: 429, headers: { 'Retry-After': '0.001' } })
    const fetchMock = vi.fn().mockResolvedValueOnce(limited()).mockResolvedValueOnce(limited()).mockResolvedValueOnce(success)
    vi.stubGlobal('fetch', fetchMock)
    const project = createProjectFromForm(defaultNewProjectForm())
    const progress = vi.fn()
    const pending = requestAssistantPlan({
      apiKey: 'key', model: DEFAULT_GROQ_MODEL,
      context: { project, rooms: [], placed: {}, ornaments: [], wallThicknesses: { exterior: 0.75, interior: 0.375 }, walls: [], units: project.plot.units },
      history: [], prompt: 'Tell me one design tip.', onProgress: progress,
    })
    await vi.advanceTimersByTimeAsync(2)
    await vi.advanceTimersByTimeAsync(2)
    await expect(pending).resolves.toMatchObject({ reply: 'Done.', actions: [] })
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(progress.mock.calls.filter(([message]) => String(message).includes('rate-limiting'))).toHaveLength(2)
  })

  it('does not retry quota or billing limit responses', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: { message: 'Monthly quota exceeded' } }), { status: 429 }))
    vi.stubGlobal('fetch', fetchMock)
    const project = createProjectFromForm(defaultNewProjectForm())
    await expect(requestAssistantPlan({
      apiKey: 'key', model: DEFAULT_GROQ_MODEL,
      context: { project, rooms: [], placed: {}, ornaments: [], wallThicknesses: { exterior: 0.75, interior: 0.375 }, walls: [], units: project.plot.units }, history: [], prompt: 'Add a tree.',
    })).rejects.toThrow(/quota reached/i)
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('checks the key and selects a model available to the account', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: [{ id: 'openai/gpt-oss-20b' }, { id: 'whisper-large-v3' }] }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(testGroqConnection('key', 'llama-3.3-70b-versatile')).resolves.toEqual({
      models: ['openai/gpt-oss-20b', 'whisper-large-v3'], selectedModel: 'openai/gpt-oss-20b',
    })
    expect(fetchMock.mock.calls[0][0]).toContain('/models')
  })

  it('matches a specifically named catalog model before a broad furniture-family fallback', async () => {
    const body = JSON.stringify({ reply: 'I prepared the wheelchair for review.', actions: [{ type: 'add_furniture', room: 'Living Room', item: 'Wheelchair 01' }] })
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content: body } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    const project = createProjectFromForm(defaultNewProjectForm())
    const plan = await requestAssistantPlan({
      apiKey: 'key', model: DEFAULT_GROQ_MODEL,
      context: { project, rooms: [], placed: {}, ornaments: [], wallThicknesses: { exterior: 0.75, interior: 0.375 }, walls: [], units: project.plot.units },
      history: [], prompt: 'Place Wheelchair 01 in the Living Room.',
    })
    expect(plan.actions).toEqual([{ type: 'add_furniture', room: 'Living Room', item: 'chair', assetId: 'ph_model_wheelchair_01' }])
    const request = JSON.parse(String(fetchMock.mock.calls[0][1]?.body))
    const catalogMessage = request.messages.find((message: { content: string }) => message.content.startsWith('RUNTIME CATALOG AND CURRENT PROJECT STATE'))
    expect(catalogMessage.content).toContain('ph_model_wheelchair_01')
    expect(catalogMessage.content).toContain('"dimensionsM"')
  })

  it('grounds extended operations in the live feature catalog and flags unmappable edits', async () => {
    const planText = JSON.stringify({
      reply: 'I updated the site and project finishes.',
      assumptions: ['The selected wall finish is a visual preview only.'],
      project: { location: 'Lagos', budget: { amount: 60000000, currency: 'NGN' }, preferences: { exteriorFinish: 'paint', outdoor: ['garden'], roofColor: '#33415c', roofMaterial: 'ph_material_roof_tiles' } },
      plot: { shape: 'rectangle', units: 'ft' },
      wallThicknesses: { exterior: 0.75 },
      actions: [
        { type: 'set_wall_thickness', kind: 'interior', value: 0.375 },
        { type: 'add_site_item', assetId: 'ph_model_quiver_tree_02', x: 5, y: 6, rotationDegrees: 45 },
        { type: 'add_furniture', room: 'Living Room', assetId: 'ph_model_modern_arm_chair_01' },
        { type: 'add_furniture', room: 'Living Room', item: 'imaginary-teleporter' },
      ],
    })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content: planText } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } })))
    const project = createProjectFromForm(defaultNewProjectForm())
    const plan = await requestAssistantPlan({
      apiKey: 'key', model: DEFAULT_GROQ_MODEL,
      context: { project, rooms: [], placed: {}, ornaments: [], wallThicknesses: { exterior: 0.75, interior: 0.375 }, walls: [], units: project.plot.units },
      history: [], prompt: 'Adjust the design controls.',
    })
    expect(plan.actions).toEqual([
      { type: 'set_wall_thickness', kind: 'interior', value: 0.375 },
      { type: 'add_site_item', kind: 'tree', assetId: 'ph_model_quiver_tree_02', x: 5, y: 6, rotationDegrees: 45 },
      { type: 'add_furniture', room: 'Living Room', item: 'armchair', assetId: 'ph_model_modern_arm_chair_01' },
    ])
    expect(plan.project?.location).toBe('Lagos')
    expect(plan.project?.preferences?.outdoor).toEqual(['garden'])
    expect(plan.project?.preferences?.roofMaterial).toBe('ph_material_roof_tiles')
    expect(plan.plot?.units).toBe('ft')
    expect(plan.assumptions).toContain('The selected wall finish is a visual preview only.')
    expect(plan.unsupported?.[0]).toContain('did not match a supported')
  })

})
