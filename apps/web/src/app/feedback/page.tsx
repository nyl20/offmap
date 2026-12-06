import { FeedbackBoard } from '@/components/feedback/feedback-board';

import styles from './page.module.css';

// No auth redirect here, unlike /account and /suggest — the board must stay
// reachable without signing in; only submitting/upvoting/commenting is
// gated (inside FeedbackBoard, mirroring ReviewsSection's sign-in prompt).
export default function FeedbackPage() {
  return (
    <main className="container">
      <div className={`${styles.hero} ${styles.squareHero}`}>
        <span className={styles.squareEyebrow}>✦ Public notices · Ideas &amp; faults ✦</span>
        <h1 className={`${styles.heroTitle} ${styles.squareTitle}`}>The Town Square</h1>
        <p className={`${styles.heroSubtitle} ${styles.squareSubtitle}`}>
          Hear ye — second the proposals that matter most, or pin up something new.
        </p>
      </div>
      <FeedbackBoard />
    </main>
  );
}
