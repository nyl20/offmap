import { FeedbackDetail } from '@/components/feedback/feedback-detail';

// No auth redirect — the board and its post detail pages stay reachable
// without signing in; only submitting/upvoting/commenting is gated inside
// FeedbackDetail.
export default async function FeedbackDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <main className="container">
      <FeedbackDetail postId={Number(id)} />
    </main>
  );
}
