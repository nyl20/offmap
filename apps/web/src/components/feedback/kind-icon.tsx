import { BugIcon, LightbulbIcon } from '@phosphor-icons/react/ssr';
import type { FeedbackKind } from '@offmap/db';

export function KindIcon({ kind, size = 16 }: { kind: FeedbackKind; size?: number }) {
  return kind === 'bug' ? <BugIcon size={size} weight="regular" /> : <LightbulbIcon size={size} weight="regular" />;
}
