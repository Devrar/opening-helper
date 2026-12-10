import { useMemo, useRef, useState, type CSSProperties } from 'react'
import { Chessboard } from 'react-chessboard'
import { legalTargets, pieceColorAt, turnOf } from '../lib/chess'

export interface BoardArrow {
  from: string
  to: string
  color?: string
}

interface Props {
  fen: string
  orientation?: 'white' | 'black'
  /** Called for a user move; return true to accept it. Omit for a read-only board. */
  onMove?: (from: string, to: string) => boolean
  lastMove?: [string, string] | null
  arrows?: BoardArrow[]
  /** Extra square styles (e.g. red flash on a wrong move). */
  squareStyles?: Record<string, CSSProperties>
  id?: string
}

const LAST_MOVE_STYLE: CSSProperties = { background: 'rgba(205, 210, 106, 0.45)' }
const SELECTED_STYLE: CSSProperties = { background: 'rgba(57, 135, 229, 0.45)' }
const TARGET_STYLE: CSSProperties = {
  background: 'radial-gradient(circle, rgba(20,20,20,0.35) 22%, transparent 24%)',
}

export function Board({ fen, orientation = 'white', onMove, lastMove, arrows, squareStyles, id }: Props) {
  const [selected, setSelected] = useState<string | null>(null)
  const [selectedFen, setSelectedFen] = useState(fen)
  // Drop the click-selection when the position changes.
  if (selectedFen !== fen) {
    setSelectedFen(fen)
    setSelected(null)
  }
  const interactive = !!onMove
  // react-chessboard keeps the drop handler from when the drag started; always call the latest one,
  // otherwise a re-render during a drag (e.g. an autosave) makes the drop act on stale state.
  const onMoveRef = useRef(onMove)
  onMoveRef.current = onMove
  const toMove = turnOf(fen)

  const styles = useMemo(() => {
    const s: Record<string, CSSProperties> = {}
    if (lastMove) {
      s[lastMove[0]] = LAST_MOVE_STYLE
      s[lastMove[1]] = LAST_MOVE_STYLE
    }
    if (selected) {
      s[selected] = SELECTED_STYLE
      for (const t of legalTargets(fen, selected)) s[t] = { ...s[t], ...TARGET_STYLE }
    }
    return { ...s, ...squareStyles }
  }, [fen, lastMove, selected, squareStyles])

  const onSquareClick = ({ square }: { square: string }) => {
    if (!interactive) return
    if (selected && selected !== square && legalTargets(fen, selected).includes(square)) {
      onMoveRef.current?.(selected, square)
      setSelected(null)
      return
    }
    setSelected(pieceColorAt(fen, square) === toMove && selected !== square ? square : null)
  }

  return (
    <div className="board">
      <Chessboard
        options={{
          id: id ?? 'board',
          position: fen,
          boardOrientation: orientation,
          allowDragging: interactive,
          animationDurationInMs: 180,
          darkSquareStyle: { backgroundColor: '#8a6f4e' },
          lightSquareStyle: { backgroundColor: '#e8d8b8' },
          squareStyles: styles,
          arrows: (arrows ?? []).map((a) => ({
            startSquare: a.from,
            endSquare: a.to,
            color: a.color ?? 'rgba(57, 135, 229, 0.8)',
          })),
          allowDrawingArrows: true,
          clearArrowsOnPositionChange: true,
          canDragPiece: ({ piece }) => interactive && (piece.pieceType[0] === 'w') === (toMove === 'white'),
          onPieceDrop: ({ sourceSquare, targetSquare }) => {
            setSelected(null)
            const handler = onMoveRef.current
            if (!handler || !targetSquare || sourceSquare === targetSquare) return false
            return handler(sourceSquare, targetSquare)
          },
          onSquareClick,
        }}
      />
    </div>
  )
}
