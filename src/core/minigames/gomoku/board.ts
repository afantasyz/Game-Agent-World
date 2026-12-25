import { GOMOKU_COLS, GOMOKU_SIZE, gomokuCoord, type Stone } from '../../../shared/gomoku'
import type { Point } from '../../../shared/model'

export function parseGomokuCommand(text = '') {
  const [verb, ...args] = text.normalize('NFKC').trim().split(/\s+/)
  return { verb: verb.toLowerCase(), arg: args.join(' ') }
}

export function parseGomokuPoint(arg: string): Point {
  const s = arg.normalize('NFKC').trim().toUpperCase()
  const match = /^([A-Z])\s*(\d{1,2})$/.exec(s) ?? /^(\d{1,2})(?:\s*,\s*|\s+)(\d{1,2})$/.exec(s)
  if (!match) throw Error('落子格式：place H8、place 8 8 或 place 8,8')
  const [, column, row] = match
  const x = /^\d/.test(column) ? Number(column) - 1 : GOMOKU_COLS.indexOf(column)
  const y = Number(row) - 1
  if (x < 0 || x >= GOMOKU_SIZE || y < 0 || y >= GOMOKU_SIZE)
    throw Error('坐标超出棋盘：列 A–O（1–15），行 1–15')
  return { x, y }
}

const axes = [
  [1, 0],
  [0, 1],
  [1, 1],
  [1, -1],
] as const
const coord = ({ x, y }: Point) => gomokuCoord(x, y)

// Only a line passing through the new stone can finish the game. Inspect
// both rays and select exactly five cells including this stone for overlines.
function lineThrough(rows: string[], { x, y }: Point): Point[] {
  const piece = rows[y][x]
  for (const [dx, dy] of axes) {
    const same = (n: number) => rows[y + dy * n]?.[x + dx * n] === piece
    let left = 0,
      right = 0
    while (left > -4 && same(left - 1)) left--
    while (right < 4 && same(right + 1)) right++
    if (right - left >= 4) {
      const first = Math.max(left, Math.min(-2, right - 4))
      return Array.from({ length: 5 }, (_, i) => ({ x: x + (first + i) * dx, y: y + (first + i) * dy }))
    }
  }
  return []
}

export class GomokuBoard {
  private rows = Array<string>(GOMOKU_SIZE).fill('.'.repeat(GOMOKU_SIZE))
  private moves: Point[] = []
  private line: Point[] = []

  get count() {
    return this.moves.length
  }
  get next(): Stone {
    return this.count % 2 ? 'white' : 'black'
  }

  place(arg: string) {
    const point = parseGomokuPoint(arg)
    const { x, y } = point
    const row = this.rows[y]
    if (row[x] !== '.') throw Error(coord(point) + ' 已有棋子，请选择空位')
    const mark = this.next === 'black' ? 'X' : 'O'
    this.rows[y] = row.slice(0, x) + mark + row.slice(x + 1)
    this.moves.push(point)
    this.line = lineThrough(this.rows, point)
    // Even on move 225 a winning line takes priority over a draw.
    return {
      coord: coord(point),
      phase: this.line.length ? 'victory' : this.count === GOMOKU_SIZE ** 2 ? 'draw' : 'playing',
    } as const
  }

  status() {
    const last = this.moves.at(-1)
    return {
      board: [
        '   ' + GOMOKU_COLS,
        ...this.rows.map((row, index) => String(index + 1).padStart(2, ' ') + ' ' + row),
      ].join('\n'),
      moves_count: this.count,
      last_move: last && coord(last),
      recent_moves: this.moves.slice(-6).map((p) => (this.rows[p.y][p.x] === 'X' ? 'B:' : 'W:') + coord(p)),
      win_line: this.line.length ? this.line.map(coord) : undefined,
    }
  }

  view() {
    const last = this.moves.at(-1)
    return {
      board: this.rows.slice(),
      movesCount: this.count,
      lastMove: last && { ...last },
      winLine: this.line.map((point) => ({ ...point })),
    }
  }
}
