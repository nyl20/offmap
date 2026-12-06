'use client';

import Link from 'next/link';
import { ArrowRightIcon, ArrowFatUpIcon, LockSimpleIcon } from '@phosphor-icons/react/ssr';
import type { MyFeedbackPostRow } from '@offmap/db';
import { formatRelativeTime } from '@offmap/shared';

import { KindIcon } from '@/components/feedback/kind-icon';
import { QuickFeedbackCard } from '@/components/feedback/quick-feedback-card';
import styles from './town-square-section.module.css';

type TownSquareSectionProps = {
  posts: MyFeedbackPostRow[];
  loading: boolean;
  onSubmitted: () => void;
};

export function TownSquareSection({ posts, loading, onSubmitted }: TownSquareSectionProps) {
  const recent = posts.slice(0, 3);

  return (
    <section className={styles.section} id="town-square" aria-labelledby="town-square-title">
      <header className={styles.head}>
        <span className={styles.eyebrow}>
          <span className={styles.ornament} aria-hidden="true">
            ✦
          </span>
          Public notices · Ideas &amp; faults
          <span className={styles.ornament} aria-hidden="true">
            ✦
          </span>
        </span>
        <h2 className={styles.title} id="town-square-title">
          The Town Square
        </h2>
        <p className={styles.subtitle}>
          Hear ye, hear ye — pin a proposal, report a fault, and second the notices you’d like to see built. The
          caretakers of OFFMAP read every one.
        </p>
        <div className={styles.rule} aria-hidden="true" />
      </header>

      <div className={styles.cards}>
        <QuickFeedbackCard kind="feature" onSubmitted={onSubmitted} />
        <QuickFeedbackCard kind="bug" onSubmitted={onSubmitted} />
      </div>

      <div className={styles.ledger}>
        <div className={styles.ledgerHead}>
          <h3 className={styles.ledgerTitle}>Your notices</h3>
          <Link href="/feedback" className={styles.visit}>
            Visit the Town Square <ArrowRightIcon size={13} weight="bold" />
          </Link>
        </div>

        {loading ? (
          <p className={styles.ledgerEmpty}>Checking the board…</p>
        ) : recent.length === 0 ? (
          <p className={styles.ledgerEmpty}>
            You haven’t pinned anything yet. Your first proposal earns +2 toward your explorer level.
          </p>
        ) : (
          <ul className={styles.ledgerList}>
            {recent.map((post) => (
              <li key={post.id}>
                <Link href={`/feedback/${post.id}`} className={styles.ledgerRow}>
                  <span className={`${styles.kind} ${post.kind === 'bug' ? styles.kindBug : styles.kindIdea}`}>
                    <KindIcon kind={post.kind} size={14} />
                  </span>
                  <span className={styles.ledgerBody}>
                    <span className={styles.ledgerPostTitle}>{post.title}</span>
                    <span className={styles.ledgerMeta}>
                      {post.kind === 'bug' ? 'Fault report' : 'Proposal'} · {formatRelativeTime(post.created_at)}
                      {post.visibility === 'dev_only' ? (
                        <span className={styles.private}>
                          <LockSimpleIcon size={11} weight="bold" /> Dev team only
                        </span>
                      ) : null}
                    </span>
                  </span>
                  <span className={styles.votes} title="Upvotes">
                    <ArrowFatUpIcon size={13} weight="fill" />
                    {post.upvote_count}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
