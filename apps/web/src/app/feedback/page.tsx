import { FeedbackBoard } from '@/components/feedback/feedback-board';

import styles from './page.module.css';

// No auth redirect here, unlike /account and /suggest — the board must stay
// reachable without signing in; only submitting/upvoting/commenting is
// gated (inside FeedbackBoard, mirroring ReviewsSection's sign-in prompt).
export default function FeedbackPage() {
  return (
    <main className="container">
      <div className={styles.hero}>
        <h1 className={styles.heroTitle}>Feature requests & bugs</h1>
        <p className={styles.heroSubtitle}>Vote up what matters most, or share something new.</p>
      </div>
      <FeedbackBoard />
    </main>
  );
}
