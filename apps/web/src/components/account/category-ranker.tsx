'use client';

import { useRef, useState } from 'react';
import { ArrowDownIcon, ArrowUpIcon, DotsSixVerticalIcon } from '@phosphor-icons/react/ssr';

import { getCategoryMeta, type OffmapCategory } from '@offmap/shared';

import { CategoryIcon } from '@/lib/icons';
import { getPageZoom } from '@/lib/page-zoom';
import styles from './category-ranker.module.css';

type CategoryRankerProps = {
  value: OffmapCategory[];
  onChange: (next: OffmapCategory[]) => void;
};

function move(list: OffmapCategory[], from: number, to: number): OffmapCategory[] {
  if (to < 0 || to >= list.length || from === to) return list;
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

// Ordered list of every category: drag a row by its grip or use its up/down
// buttons (keyboard) to reorder. Rank 1 shows first on Home and Discover.
// Shared by the sign-up step and the account settings section.
//
// Dragging uses pointer events rather than native HTML drag-and-drop —
// mobile browsers don't fire the native drag events for touch, so dragging
// silently did nothing on phones. Mouse can grab anywhere on the row; touch
// and pen start from the grip (which has touch-action: none), so swiping
// the rest of the list still scrolls the page.
export function CategoryRanker({ value, onChange }: CategoryRankerProps) {
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);
  const [dragOffset, setDragOffset] = useState(0);
  const rowRefs = useRef<(HTMLLIElement | null)[]>([]);
  // Row midpoints are snapshotted at drag start — the list itself doesn't
  // reorder until the drop, so they stay valid for the whole drag.
  const dragRef = useRef<{ pointerId: number; from: number; startY: number; mids: number[] } | null>(null);

  function startDrag(e: React.PointerEvent<HTMLElement>, index: number) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const mids = rowRefs.current.map((el) => {
      const r = el?.getBoundingClientRect();
      return r ? r.top + r.height / 2 : 0;
    });
    dragRef.current = { pointerId: e.pointerId, from: index, startY: e.clientY, mids };
    rowRefs.current[index]?.setPointerCapture(e.pointerId);
    e.preventDefault(); // no text selection while dragging with a mouse
    setDragIndex(index);
    setOverIndex(index);
    setDragOffset(0);
  }

  function handlePointerMove(e: React.PointerEvent<HTMLLIElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    // Rects/clientY are on-screen px; the transform is in CSS px.
    setDragOffset((e.clientY - drag.startY) / getPageZoom());
    // Drop position = how many of the other rows sit above the pointer.
    let target = 0;
    drag.mids.forEach((mid, i) => {
      if (i !== drag.from && mid < e.clientY) target += 1;
    });
    setOverIndex(target);
  }

  function endDrag(e: React.PointerEvent<HTMLLIElement>, commit: boolean) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    dragRef.current = null;
    if (commit && overIndex !== null && overIndex !== drag.from) onChange(move(value, drag.from, overIndex));
    setDragIndex(null);
    setOverIndex(null);
    setDragOffset(0);
  }

  return (
    <ol className={`${styles.list} ${dragIndex !== null ? styles.listDragging : ''}`} aria-label="Category ranking">
      {value.map((id, index) => {
        const meta = getCategoryMeta(id);
        const label = meta?.label ?? id;
        const isDragging = dragIndex === index;
        return (
          <li
            key={id}
            ref={(el) => {
              rowRefs.current[index] = el;
            }}
            // Drop spot: the row currently where the dragged one would land.
            className={`${styles.row} ${isDragging ? styles.dragging : ''} ${
              dragIndex !== null && !isDragging && overIndex === index ? styles.dropTarget : ''
            }`}
            style={isDragging ? { transform: `translateY(${dragOffset}px)` } : undefined}
            onPointerDown={(e) => {
              // Mouse: the whole row is a drag surface (except its buttons).
              if (e.pointerType !== 'mouse' || (e.target as Element).closest('button')) return;
              startDrag(e, index);
            }}
            onPointerMove={handlePointerMove}
            onPointerUp={(e) => endDrag(e, true)}
            onPointerCancel={(e) => endDrag(e, false)}
          >
            <span
              className={styles.handle}
              aria-hidden="true"
              onPointerDown={(e) => {
                if (e.pointerType === 'mouse') return; // the row handles mouse
                startDrag(e, index);
              }}
            >
              <DotsSixVerticalIcon size={18} weight="bold" />
            </span>
            <span className={styles.rank}>{index + 1}</span>
            <span className={styles.icon} aria-hidden="true">
              <CategoryIcon category={id} size={18} />
            </span>
            <span className={styles.label}>{label}</span>
            <span className={styles.controls}>
              <button
                type="button"
                className={styles.moveButton}
                onClick={() => onChange(move(value, index, index - 1))}
                disabled={index === 0}
                aria-label={`Move ${label} up`}
              >
                <ArrowUpIcon size={14} weight="bold" />
              </button>
              <button
                type="button"
                className={styles.moveButton}
                onClick={() => onChange(move(value, index, index + 1))}
                disabled={index === value.length - 1}
                aria-label={`Move ${label} down`}
              >
                <ArrowDownIcon size={14} weight="bold" />
              </button>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

