'use client';

import type { ReactNode } from 'react';

import styles from './map-tool-rail.module.css';

export type MapToolRailItem = {
  key: string;
  label: string;
  icon: ReactNode;
  active: boolean;
  onClick: () => void;
};

// A generic vertical column of circular icon buttons, floated top-left on
// the map under the filters overlay's "All" pill. Deliberately knows nothing
// about draw/route specifically — adding a future tool is just appending to
// the `tools` array passed in from map-view.tsx.
export function MapToolRail({ tools }: { tools: MapToolRailItem[] }) {
  return (
    <div className={styles.rail} data-tour="map-tools">
      {tools.map((tool) => (
        <button
          key={tool.key}
          type="button"
          className={`${styles.toolButton} ${tool.active ? styles.toolButtonActive : ''}`}
          aria-label={tool.label}
          aria-pressed={tool.active}
          onClick={tool.onClick}
        >
          {tool.icon}
        </button>
      ))}
    </div>
  );
}
