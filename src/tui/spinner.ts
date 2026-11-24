import { RGBA } from "@opentui/core"
import { createEffect, createSignal, onCleanup } from "solid-js"

/**
 * The exact six-dot braille cycle OpenCode uses for its native session tabs
 * (`packages/tui/src/component/spinner-frames.ts`). Keeping frames and cadence
 * identical makes the plugin's running indicators feel native.
 */
export const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const

export const SPINNER_INTERVAL_MS = 80

export function normalizeSpinnerIndex(index: number): number {
  const size = SPINNER_FRAMES.length
  return ((Math.trunc(index) % size) + size) % size
}

export function spinnerFrameAt(index: number): string {
  return SPINNER_FRAMES[normalizeSpinnerIndex(index)] ?? SPINNER_FRAMES[0]
}

const [frameIndex, setFrameIndex] = createSignal(0)
let consumers = 0
let timer: ReturnType<typeof setInterval> | undefined

function start(): void {
  if (timer !== undefined) return
  timer = setInterval(() => setFrameIndex((current) => normalizeSpinnerIndex(current + 1)), SPINNER_INTERVAL_MS)
}

function stop(): void {
  if (timer === undefined) return
  clearInterval(timer)
  timer = undefined
  setFrameIndex(0)
}

/** The current shared frame; reactive wherever it is read inside a component. */
export function spinnerFrame(): string {
  return spinnerFrameAt(frameIndex())
}

/**
 * Subscribes a component to the shared spinner. Any number of tabs/rows can
 * consume this while only one interval runs. Pass an `active` predicate so the
 * interval exists only while a running indicator is actually visible; it stops
 * as soon as the last active consumer unmounts or goes idle.
 */
export function useSpinnerFrame(active: () => boolean = () => true): () => string {
  let acquired = false
  const acquire = () => {
    if (acquired) return
    acquired = true
    consumers += 1
    start()
  }
  const release = () => {
    if (!acquired) return
    acquired = false
    consumers = Math.max(0, consumers - 1)
    if (consumers === 0) stop()
  }
  createEffect(() => {
    if (active()) acquire()
    else release()
  })
  onCleanup(release)
  return spinnerFrame
}

// ---------------------------------------------------------------------------
// Knight Rider block scanner — exact replica of OpenCode's native prompt bar
// (`packages/tui/src/ui/spinner.ts` + `component/prompt/index.tsx`)
// ---------------------------------------------------------------------------

export const KNIGHT_RIDER_WIDTH = 8
export const KNIGHT_RIDER_HOLD_START = 30
export const KNIGHT_RIDER_HOLD_END = 9
export const KNIGHT_RIDER_TRAIL_STEPS = 6
export const KNIGHT_RIDER_INACTIVE_FACTOR = 0.6
export const KNIGHT_RIDER_MIN_ALPHA = 0.3
export const KNIGHT_RIDER_INTERVAL_MS = 40
export const KNIGHT_RIDER_TOTAL_FRAMES =
  KNIGHT_RIDER_WIDTH + KNIGHT_RIDER_HOLD_END + (KNIGHT_RIDER_WIDTH - 1) + KNIGHT_RIDER_HOLD_START

export interface KnightRiderCell {
  readonly char: "■" | "⬝"
  readonly fg: RGBA
}

interface ScannerState {
  readonly activePosition: number
  readonly isHolding: boolean
  readonly holdProgress: number
  readonly holdTotal: number
  readonly movementProgress: number
  readonly movementTotal: number
  readonly isMovingForward: boolean
}

export function normalizeKnightRiderIndex(index: number): number {
  const size = KNIGHT_RIDER_TOTAL_FRAMES
  return ((Math.trunc(index) % size) + size) % size
}

function scannerStateAt(frame: number): ScannerState {
  const forwardFrames = KNIGHT_RIDER_WIDTH
  const holdEndFrames = KNIGHT_RIDER_HOLD_END
  const backwardFrames = KNIGHT_RIDER_WIDTH - 1

  if (frame < forwardFrames) {
    return {
      activePosition: frame,
      isHolding: false,
      holdProgress: 0,
      holdTotal: 0,
      movementProgress: frame,
      movementTotal: forwardFrames,
      isMovingForward: true,
    }
  }
  if (frame < forwardFrames + holdEndFrames) {
    return {
      activePosition: KNIGHT_RIDER_WIDTH - 1,
      isHolding: true,
      holdProgress: frame - forwardFrames,
      holdTotal: holdEndFrames,
      movementProgress: 0,
      movementTotal: 0,
      isMovingForward: true,
    }
  }
  if (frame < forwardFrames + holdEndFrames + backwardFrames) {
    const backwardIndex = frame - forwardFrames - holdEndFrames
    return {
      activePosition: KNIGHT_RIDER_WIDTH - 2 - backwardIndex,
      isHolding: false,
      holdProgress: 0,
      holdTotal: 0,
      movementProgress: backwardIndex,
      movementTotal: backwardFrames,
      isMovingForward: false,
    }
  }
  return {
    activePosition: 0,
    isHolding: true,
    holdProgress: frame - forwardFrames - holdEndFrames - backwardFrames,
    holdTotal: KNIGHT_RIDER_HOLD_START,
    movementProgress: 0,
    movementTotal: 0,
    isMovingForward: false,
  }
}

export function deriveKnightRiderTrail(base: RGBA): readonly RGBA[] {
  const colors: RGBA[] = []
  for (let i = 0; i < KNIGHT_RIDER_TRAIL_STEPS; i += 1) {
    let alpha: number
    let brightness: number
    if (i === 0) {
      alpha = 1.0
      brightness = 1.0
    } else if (i === 1) {
      alpha = 0.9
      brightness = 1.15
    } else {
      alpha = Math.pow(0.65, i - 1)
      brightness = 1.0
    }
    colors.push(
      RGBA.fromValues(
        Math.min(1.0, base.r * brightness),
        Math.min(1.0, base.g * brightness),
        Math.min(1.0, base.b * brightness),
        alpha,
      ),
    )
  }
  return colors
}

export function knightRiderCellsAt(
  index: number,
  baseColor: RGBA,
  trail: readonly RGBA[] = deriveKnightRiderTrail(baseColor),
): readonly KnightRiderCell[] {
  const frame = normalizeKnightRiderIndex(index)
  const state = scannerStateAt(frame)

  let fadeFactor = 1.0
  if (state.isHolding && state.holdTotal > 0) {
    const progress = Math.min(state.holdProgress / state.holdTotal, 1)
    fadeFactor = Math.max(KNIGHT_RIDER_MIN_ALPHA, 1 - progress * (1 - KNIGHT_RIDER_MIN_ALPHA))
  } else if (!state.isHolding && state.movementTotal > 0) {
    const progress = Math.min(state.movementProgress / Math.max(1, state.movementTotal - 1), 1)
    fadeFactor = KNIGHT_RIDER_MIN_ALPHA + progress * (1 - KNIGHT_RIDER_MIN_ALPHA)
  }
  const inactiveColor = RGBA.fromValues(
    baseColor.r,
    baseColor.g,
    baseColor.b,
    KNIGHT_RIDER_INACTIVE_FACTOR * fadeFactor,
  )

  const cells: KnightRiderCell[] = []
  for (let charIndex = 0; charIndex < KNIGHT_RIDER_WIDTH; charIndex += 1) {
    const directionalDistance = state.isMovingForward
      ? state.activePosition - charIndex
      : charIndex - state.activePosition
    let colorIndex = -1
    if (state.isHolding) {
      colorIndex = directionalDistance + state.holdProgress
    } else if (directionalDistance === 0) {
      colorIndex = 0
    } else if (directionalDistance > 0 && directionalDistance < trail.length) {
      colorIndex = directionalDistance
    }

    const active = colorIndex >= 0 && colorIndex < trail.length
    cells.push({
      char: active ? "■" : "⬝",
      fg: active ? (trail[colorIndex] ?? inactiveColor) : inactiveColor,
    })
  }
  return cells
}

const [knightIndex, setKnightIndex] = createSignal(0)
let knightConsumers = 0
let knightTimer: ReturnType<typeof setInterval> | undefined

function startKnight(): void {
  if (knightTimer !== undefined) return
  knightTimer = setInterval(
    () => setKnightIndex((current) => normalizeKnightRiderIndex(current + 1)),
    KNIGHT_RIDER_INTERVAL_MS,
  )
}

function stopKnight(): void {
  if (knightTimer === undefined) return
  clearInterval(knightTimer)
  knightTimer = undefined
  setKnightIndex(0)
}

export function useKnightRiderFrame(active: () => boolean = () => true): () => number {
  let acquired = false
  const acquire = () => {
    if (acquired) return
    acquired = true
    knightConsumers += 1
    startKnight()
  }
  const release = () => {
    if (!acquired) return
    acquired = false
    knightConsumers = Math.max(0, knightConsumers - 1)
    if (knightConsumers === 0) stopKnight()
  }
  createEffect(() => {
    if (active()) acquire()
    else release()
  })
  onCleanup(release)
  return knightIndex
}
