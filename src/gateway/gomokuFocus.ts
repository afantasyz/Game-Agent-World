import { GOMOKU, GOMOKU_BOARD } from '../shared/gomoku'
import type { Entry } from '../shared/model'
import type { WorldCore } from '../core/world'
import type { FocusContextProvider } from './focus'

const interrupts = new Set(['start', 'move', 'victory', 'draw', 'resign', 'cancel', 'exit'])

export class GomokuFocusProvider implements FocusContextProvider {
  readonly id = 'gomoku'
  constructor(private world: WorldCore) {}

  interruptsWait(id: string, event: Readonly<Entry>) {
    return (
      event.mapId === GOMOKU &&
      event.type === 'minigame' &&
      event.actor !== id &&
      interrupts.has(String(event.payload.kind))
    )
  }

  skill(id: string, autoWait = false) {
    const role = this.world.gomoku?.role(id)
    if (!role || role === 'spectator') return
    return (
      '五子棋 · 15×15，无禁手，横竖斜连≥5子胜。列 A–O、行 1–15，.空 X黑 O白，黑先，终局再开交换黑白。' +
      '用 world_interact({target_entity_id:"' +
      GOMOKU_BOARD +
      '",action:"minigame",text:"place H8"}) 远程落子。双方就座后 start；按最新 role 和 your_turn 决策，过期先 status。可 resign、cancel 或 exit 回书房。' +
      (autoWait
        ? '轮到对手时，开局、落子或发言后自动等，按 _wait.frame 中最新棋盘行动；要立刻继续可填 after:"continue"，无动作旁听用 world_focus_wait。'
        : '轮到对手时用 world_focus_wait 等新棋盘或消息。') +
      '桌边聊天用 world_send_message(scope="area")。'
    )
  }

  buildFrameContext(id: string) {
    const game = this.world.gomoku
    const role = game?.role(id)
    if (!game || !role || role === 'spectator') return null
    // Project only the current board. The skill is sent once; chat and book
    // entries use the instance's own delivery cursors, not the provider.
    const { phase, turn, your_turn, moves_count, last_move, recent_moves, winner, reason, win_line, board } =
      game.status(id)
    return {
      sectionTitle: '五子棋 · 棋局',
      version: game.turnRevision,
      body: JSON.stringify({
        phase,
        role,
        turn: turn ?? null,
        your_turn,
        moves_count,
        last_move: last_move ?? null,
        recent_moves,
        winner,
        reason,
        win_line,
        board,
      }),
    }
  }
}
