import styles from './detail-panel.module.css';

type DetailPanelProps = {
  label: string;
  icon?: React.ReactNode;
  children: React.ReactNode;
};

// Boxed section for Hours/Location/Source — the bordered-card counterpart to
// the plain heading+paragraph `.section` convention already used for "About"
// on both detail pages. Shared between venue and event pages wherever a
// panel (not a prose block) is the right shape.
export function DetailPanel({ label, icon, children }: DetailPanelProps) {
  return (
    <div className={styles.panel}>
      <div className={styles.header}>
        {icon}
        <span className={styles.label}>{label}</span>
      </div>
      {children}
    </div>
  );
}
