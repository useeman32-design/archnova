export interface RoomLayoutSpec {
  name: string
  category: string
  width: number
  length: number
  x?: number
  y?: number
}

export interface RoomLayoutResult<T extends RoomLayoutSpec> {
  rooms: T[]
  changed: boolean
  reason: 'completed-missing-positions' | 'improved-connectivity-or-adjacency' | 'kept-model-layout' | 'no-valid-arrangement'
  score?: number
}

interface PlacedSpec<T extends RoomLayoutSpec> {
  index: number
  room: T
  x: number
  y: number
}

interface LayoutState<T extends RoomLayoutSpec> {
  placed: PlacedSpec<T>[]
  score: number
}

const BEAM_WIDTH = 32
const EPSILON = 1e-5
const PREFERRED_PAIRS = new Set([
  'living|dining', 'dining|living', 'dining|kitchen', 'kitchen|dining', 'living|kitchen', 'kitchen|living',
  'bedroom|bathroom', 'bathroom|bedroom', 'kitchen|storage', 'storage|kitchen', 'kitchen|laundry', 'laundry|kitchen',
  'living|porch', 'porch|living', 'bedroom|circulation', 'circulation|bedroom', 'study|circulation', 'circulation|study',
])
const DISCOURAGED_PAIRS = new Set([
  'kitchen|bathroom', 'bathroom|kitchen', 'dining|bathroom', 'bathroom|dining', 'living|bathroom', 'bathroom|living',
  'garage|bedroom', 'bedroom|garage', 'garage|living', 'living|garage',
])

/**
 * Completes or repairs a model-proposed rectangular room layout using a small,
 * deterministic beam search. It prefers connected rooms, common functional
 * adjacencies, modest public/private separation, and a compact envelope.
 * This is a conceptual layout heuristic, not architectural or code validation.
 */
export function arrangeAssistantRooms<T extends RoomLayoutSpec>(
  rooms: T[],
  plotWidth: number,
  plotLength: number,
  preserveValidModelLayout = false,
): RoomLayoutResult<T> {
  if (!rooms.length || rooms.length > 30 || !(plotWidth > 0) || !(plotLength > 0)) {
    return { rooms, changed: false, reason: 'no-valid-arrangement' }
  }

  const modelScore = scoreArrangement(rooms, plotWidth, plotLength)
  if (Number.isFinite(modelScore) && preserveValidModelLayout) {
    return { rooms, changed: false, reason: 'kept-model-layout', score: modelScore }
  }

  const missingPositions = rooms.some((room) => room.x === undefined || room.y === undefined)
  const roomOrder = rooms.map((room, index) => ({ room, index }))
    .sort((a, b) => layoutPriority(a.room.category) - layoutPriority(b.room.category)
      || b.room.width * b.room.length - a.room.width * a.room.length
      || a.index - b.index)

  let states: LayoutState<T>[] = [{ placed: [], score: 0 }]
  for (const entry of roomOrder) {
    const next: LayoutState<T>[] = []
    const geometryRoom = { ...entry.room, width: round1(entry.room.width), length: round1(entry.room.length) }
    for (const state of states) {
      for (const point of candidatePositions(geometryRoom, state.placed, plotWidth, plotLength)) {
        const placed: PlacedSpec<T> = { index: entry.index, room: geometryRoom, ...point }
        if (!fits(placed, state.placed, plotWidth, plotLength)) continue
        if (state.placed.length && !state.placed.some((other) => sharedWallLength(placed, other) > EPSILON)) continue
        const partial = [...state.placed, placed]
        next.push({ placed: partial, score: scoreAfterPlacement(state.score, placed, state.placed) })
      }
    }
    if (!next.length) return Number.isFinite(modelScore)
      ? { rooms, changed: false, reason: 'kept-model-layout', score: modelScore }
      : { rooms, changed: false, reason: 'no-valid-arrangement' }
    next.sort((a, b) => b.score - a.score || comparePlacementOrder(a.placed, b.placed))
    states = next.slice(0, BEAM_WIDTH)
  }

  const best = states[0]
  if (!best || best.placed.length !== rooms.length) return { rooms, changed: false, reason: 'no-valid-arrangement' }
  const optimized = rooms.map((room, index) => {
    const point = best.placed.find((item) => item.index === index)
    return point ? { ...room, x: round1(point.x), y: round1(point.y) } : room
  })
  const bestScore = scoreArrangement(optimized, plotWidth, plotLength)
  if (!Number.isFinite(bestScore)) return { rooms, changed: false, reason: 'no-valid-arrangement' }
  if (!missingPositions && Number.isFinite(modelScore) && bestScore <= modelScore + 0.5) {
    return { rooms, changed: false, reason: 'kept-model-layout', score: modelScore }
  }
  return {
    rooms: optimized,
    changed: true,
    reason: missingPositions ? 'completed-missing-positions' : 'improved-connectivity-or-adjacency',
    score: bestScore,
  }
}

function layoutPriority(category: string): number {
  const priorities: Record<string, number> = {
    living: 0, dining: 1, kitchen: 2, porch: 3, circulation: 4,
    bedroom: 5, bathroom: 6, study: 7, balcony: 8, laundry: 9, storage: 10,
    garage: 11, garden: 12, pool: 13, other: 14,
  }
  return priorities[category] ?? 14
}

function zone(category: string): 'public' | 'private' | 'service' | 'other' {
  if (['living', 'dining', 'kitchen', 'porch', 'circulation'].includes(category)) return 'public'
  if (['bedroom', 'bathroom', 'study', 'balcony'].includes(category)) return 'private'
  if (['laundry', 'storage', 'garage'].includes(category)) return 'service'
  return 'other'
}

function candidatePositions<T extends RoomLayoutSpec>(room: T, placed: PlacedSpec<T>[], plotWidth: number, plotLength: number): { x: number; y: number }[] {
  if (room.width > plotWidth || room.length > plotLength) return []
  if (!placed.length) return [{ x: 0, y: 0 }, { x: round1(plotWidth - room.width), y: 0 }, { x: 0, y: round1(plotLength - room.length) }]
  const xs = new Set<number>([0, round1(plotWidth - room.width)])
  const ys = new Set<number>([0, round1(plotLength - room.length)])
  for (const item of placed) {
    const right = round1(item.x + item.room.width)
    const top = round1(item.y + item.room.length)
    xs.add(round1(item.x))
    xs.add(right)
    xs.add(round1(item.x + item.room.width - room.width))
    ys.add(round1(item.y))
    ys.add(top)
    ys.add(round1(item.y + item.room.length - room.length))
  }
  const candidates: { x: number; y: number }[] = []
  for (const y of ys) for (const x of xs) candidates.push({ x, y })
  return candidates
}

function fits<T extends RoomLayoutSpec>(candidate: PlacedSpec<T>, placed: PlacedSpec<T>[], plotWidth: number, plotLength: number): boolean {
  const { room, x, y } = candidate
  if (x < -EPSILON || y < -EPSILON || x + room.width > plotWidth + EPSILON || y + room.length > plotLength + EPSILON) return false
  return !placed.some((other) => overlaps(candidate, other))
}

function overlaps<T extends RoomLayoutSpec>(a: PlacedSpec<T>, b: PlacedSpec<T>): boolean {
  return a.x < b.x + b.room.width - EPSILON && a.x + a.room.width > b.x + EPSILON
    && a.y < b.y + b.room.length - EPSILON && a.y + a.room.length > b.y + EPSILON
}

function sharedWallLength<T extends RoomLayoutSpec>(a: PlacedSpec<T>, b: PlacedSpec<T>): number {
  const vertical = Math.abs(a.x + a.room.width - b.x) <= EPSILON || Math.abs(b.x + b.room.width - a.x) <= EPSILON
    ? Math.max(0, Math.min(a.y + a.room.length, b.y + b.room.length) - Math.max(a.y, b.y))
    : 0
  const horizontal = Math.abs(a.y + a.room.length - b.y) <= EPSILON || Math.abs(b.y + b.room.length - a.y) <= EPSILON
    ? Math.max(0, Math.min(a.x + a.room.width, b.x + b.room.width) - Math.max(a.x, b.x))
    : 0
  return vertical + horizontal
}

function scoreArrangement<T extends RoomLayoutSpec>(rooms: T[], plotWidth: number, plotLength: number): number {
  if (rooms.some((room) => room.x === undefined || room.y === undefined)) return Number.NEGATIVE_INFINITY
  const placed = rooms.map((room, index) => ({ index, room: { ...room, width: round1(room.width), length: round1(room.length) }, x: room.x!, y: room.y! }))
  if (placed.some((item) => !fits(item, placed.filter((other) => other.index !== item.index), plotWidth, plotLength))) return Number.NEGATIVE_INFINITY
  if (!isConnected(placed)) return Number.NEGATIVE_INFINITY
  return scorePlaced(placed)
}

function isConnected<T extends RoomLayoutSpec>(placed: PlacedSpec<T>[]): boolean {
  if (placed.length <= 1) return true
  const reached = new Set([placed[0].index])
  let changed = true
  while (changed) {
    changed = false
    for (const a of placed) {
      if (!reached.has(a.index)) continue
      for (const b of placed) {
        if (reached.has(b.index) || sharedWallLength(a, b) <= EPSILON) continue
        reached.add(b.index)
        changed = true
      }
    }
  }
  return reached.size === placed.length
}

function scorePlaced<T extends RoomLayoutSpec>(placed: PlacedSpec<T>[]): number {
  let score = 0
  for (let i = 0; i < placed.length; i += 1) {
    for (let j = i + 1; j < placed.length; j += 1) score += pairScore(placed[i], placed[j])
  }
  return score - envelopeWaste(placed) * 0.04
}

function scoreAfterPlacement<T extends RoomLayoutSpec>(baseScore: number, candidate: PlacedSpec<T>, existing: PlacedSpec<T>[]): number {
  const pairScoreDelta = existing.reduce((sum, other) => sum + pairScore(candidate, other), 0)
  return baseScore + pairScoreDelta - (envelopeWaste([...existing, candidate]) - envelopeWaste(existing)) * 0.04
}

function pairScore<T extends RoomLayoutSpec>(a: PlacedSpec<T>, b: PlacedSpec<T>): number {
  const shared = sharedWallLength(a, b)
  if (shared <= EPSILON) return 0
  const key = `${a.room.category}|${b.room.category}`
  let score = 0
  if (PREFERRED_PAIRS.has(key)) score += 7 + Math.min(shared, 12) * 2
  else if (DISCOURAGED_PAIRS.has(key)) score -= 5 + Math.min(shared, 12) * 1.5
  else score += Math.min(shared, 8) * 0.45
  const zoneA = zone(a.room.category), zoneB = zone(b.room.category)
  if (zoneA !== 'other' && zoneB !== 'other' && zoneA === zoneB) score += 2
  else if (zoneA !== 'other' && zoneB !== 'other') score -= 1.25
  return score
}

function envelopeWaste<T extends RoomLayoutSpec>(placed: PlacedSpec<T>[]): number {
  if (!placed.length) return 0
  const minX = Math.min(...placed.map((item) => item.x))
  const minY = Math.min(...placed.map((item) => item.y))
  const maxX = Math.max(...placed.map((item) => item.x + item.room.width))
  const maxY = Math.max(...placed.map((item) => item.y + item.room.length))
  const area = placed.reduce((sum, item) => sum + item.room.width * item.room.length, 0)
  return Math.max(0, (maxX - minX) * (maxY - minY) - area)
}

function comparePlacementOrder<T extends RoomLayoutSpec>(a: PlacedSpec<T>[], b: PlacedSpec<T>[]): number {
  const key = (items: PlacedSpec<T>[]) => items.map((item) => `${item.index}:${item.x.toFixed(1)},${item.y.toFixed(1)}`).join('|')
  return key(a).localeCompare(key(b))
}

function round1(value: number): number { return Math.round(value * 10) / 10 }
