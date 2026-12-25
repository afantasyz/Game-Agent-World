import type { Message, Point, Room } from './model'

export const GOMOKU = 'inst_gomoku'
export const GOMOKU_TABLE = 'obj_study_gomoku'
export const GOMOKU_BOARD = 'obj_gomoku_board'
export const GOMOKU_COLS = 'ABCDEFGHIJKLMNO'
export const GOMOKU_SIZE = GOMOKU_COLS.length
export const gomokuRoom: Room = {
  name: '五子棋室',
  width: 16,
  height: 14,
  indoor: true,
  entry: { x: 7, y: 9 },
  exits: [],
  props: [
    {
      id: GOMOKU_BOARD,
      name: '五子棋盘',
      kind: 'gomoku',
      x: 7,
      y: 6,
      w: 2,
      h: 1,
      actions: ['minigame'],
      labels: { minigame: '远程落子' },
    },
  ],
}

export const gomokuRoles = ['black', 'white', 'spectator'] as const
export type GomokuRole = (typeof gomokuRoles)[number]
export type Stone = Exclude<GomokuRole, 'spectator'>
export const gomokuNames = { black: '黑棋', white: '白棋', spectator: '观战' }
export type GomokuPhase = 'ready' | 'playing' | 'victory' | 'draw'
type Player = { id: string; name: string }
export type GomokuChoice = { role: GomokuRole; name: string; occupied_by?: Player }

// Board coordinates are independent of the room's tile grid.
// Rendering uses zero-based x/y; the command protocol uses A1 through O15.
export const gomokuCoord = (x: number, y: number) => GOMOKU_COLS[x] + (y + 1)

type Table = {
  phase: GomokuPhase
  role: GomokuRole
  turn?: Stone
  winner?: Stone
  reason?: 'five' | 'resign' | 'exit' | 'cancel'
  players: Partial<Record<Stone, Player>>
  spectators: number
}

export type GomokuStatus = Table & {
  version: number
  your_turn: boolean
  board: string
  moves_count: number
  last_move?: string
  recent_moves: string[]
  win_line?: string[]
}

export type GomokuView = Table & {
  turnRevision: number
  board: string[] // board[y][x] is '.', 'X' or 'O'
  movesCount: number
  lastMove?: Point
  winLine: Point[]
  messages: Pick<Message, 'seq' | 'sender' | 'content' | 'scope'>[]
}
