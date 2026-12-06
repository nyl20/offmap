'use client';

import { useState } from 'react';
import { ArrowDownIcon, ArrowUpIcon, DotsSixVerticalIcon } from '@phosphor-icons/react/ssr';

import { getCategoryMeta, type OffmapCategory } from '@offmap/shared';

import { CategoryIcon } from '@/lib/icons';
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

// Ordered list of every category: drag a row (mouse) or use its up/down
// buttons (touch, keyboard) to reorder. Rank 1 shows first on Home and
// Discover. Shared by the sign-up step and the account settings section.
export function CategoryRanker({ value, onChange }: CategoryRankerProps) {
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);

  function endDrag() {
    setDragIndex(null);
    setOverIndex(null);
  }

  return (
    <ol className={styles.list} aria-label="Category ranking">
      {value.map((id, index) => {
        const meta = getCategoryMeta(id);
        const label = meta?.label ?? id;
        return (
          <li
            key={id}
            className={`${styles.row} ${dragIndex === index ? styles.dragging : ''} ${
              overIndex === index && dragIndex !== null && dragIndex !== index ? styles.dropTarget : ''
            }`}
            draggable
            onDragStart={(e) => {
              setDragIndex(index);
              e.dataTransfer.effectAllowed = 'move';
              // Firefox won't start a drag without some data set.
              e.dataTransfer.setData('text/plain', id);
            }}
            onDragOver={(e) => {
              if (dragIndex === null) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
              if (overIndex !== index) setOverIndex(index);
            }}
            onDrop={(e) => {
              e.preventDefault();
              if (dragIndex !== null) onChange(move(value, dragIndex, index));
              endDrag();
            }}
            onDragEnd={endDrag}
          >
            <span className={styles.handle} aria-hidden="true">
              <DotsSixVerticalIcon size={16} weight="bold" />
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
