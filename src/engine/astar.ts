import { GRID_COLS, GRID_ROWS } from '../config/constants'
import type { GridCoord, NoFlyZone } from '../types/kestrel'

const directions = [[1, 0], [-1, 0], [0, 1], [0, -1]]
const inside = ({ x, y }: GridCoord) => x >= 0 && x < GRID_COLS && y >= 0 && y < GRID_ROWS

export function isCellBlocked({ x, y }: GridCoord, zones: NoFlyZone[]): boolean {
  return !inside({ x, y }) || zones.some(z => z.active && x >= z.xMin && x <= z.xMax &&
    y >= z.yMin && y <= z.yMax)
}

interface Node {
  cell: GridCoord
  parent?: Node
  direction: number
  cost: number
  estimate: number
  blocked: boolean
}

export function findPathAStar(start: GridCoord, goal: GridCoord, zones: NoFlyZone[],
  cache?: Map<string, GridCoord[] | null>): GridCoord[] | null {
  const key = `${start.x},${start.y}->${goal.x},${goal.y}`
  const cached = cache?.get(key)
  if (cached !== undefined) return cached
  const save = (path: GridCoord[] | null) => {
    cache?.set(key, path)
    return path
  }
  if (!inside(start) || isCellBlocked(goal, zones)) return save(null)

  // A clear Manhattan path with at most one turn attains both lower bounds.
  // Try horizontal first to preserve the cardinal expansion order.
  if (!isCellBlocked(start, zones)) {
    for (const horizontal of [true, false]) {
      const path = [start]
      let { x, y } = start
      while (x !== goal.x || y !== goal.y) {
        if (x !== goal.x && (horizontal || y === goal.y)) x += Math.sign(goal.x - x)
        else y += Math.sign(goal.y - y)
        if (isCellBlocked({ x, y }, zones)) break
        path.push({ x, y })
      }
      if (x === goal.x && y === goal.y) return save(path)
    }
  }

  // Integer thousandths avoid floating-point drift on equal-cost paths.
  const open: Node[] = [{ cell: start, direction: -1, cost: 0, estimate: 0,
    blocked: isCellBlocked(start, zones) }]
  const best = new Map<number, number>()
  while (open.length) {
    let index = 0
    for (let i = 1; i < open.length; i++) {
      if (open[i].estimate < open[index].estimate) index = i
    }
    const current = open.splice(index, 1)[0]
    if (current.cell.x === goal.x && current.cell.y === goal.y) {
      const path: GridCoord[] = []
      for (let n: Node | undefined = current; n; n = n.parent) path.push(n.cell)
      return save(path.reverse())
    }
    for (const [direction, [dx, dy]] of directions.entries()) {
      const x = current.cell.x + dx
      const y = current.cell.y + dy
      const cell = { x, y }
      if (!inside(cell)) continue
      const blocked = isCellBlocked(cell, zones)
      if (blocked && !current.blocked) continue
      const cost = current.cost + 1000 + Number(!!current.parent && direction !== current.direction)
      // Incoming heading changes the cost of the next step.
      const state = (y * GRID_COLS + x) * 4 + direction
      if ((best.get(state) ?? Infinity) <= cost) continue
      best.set(state, cost)
      const estimate = cost + 1000 * (Math.abs(goal.x - x) + Math.abs(goal.y - y))
      open.push({ cell, parent: current, direction, cost, estimate, blocked })
    }
  }
  return save(null)
}

