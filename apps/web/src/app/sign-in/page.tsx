import { SignInExperience } from '@/components/auth/sign-in-experience';

import styles from './page.module.css';

type PageProps = {
  searchParams: Promise<{
    next?: string;
    error?: string;
    type?: string;
    mode?: string;
  }>;
};

export default async function SignInPage({ searchParams }: PageProps) {
  const { next, error, type, mode } = await searchParams;
  const organizer = type === 'organizer' && mode !== 'forgot';

  return (
    <main className="container">
      <div className={styles.hero}>
        <h1 className={styles.heroTitle}>{organizer ? 'Post your events on OFFMAP' : 'Sign in'}</h1>
        <p className={styles.heroSubtitle}>
          {organizer
            ? 'Create your account and apply in one go. Approved organizers post straight to the map, get a public page with their socials, and see who’s viewing, clicking and going.'
            : 'Sign in to save events and places, and pick up where you left off.'}
        </p>
      </div>
      <SignInExperience
        next={next ?? '/'}
        initialError={
          error === 'auth'
            ? 'That link expired or was already used — try again.'
            : error === 'reset'
              ? 'That reset link expired or was already used — request a new one below.'
              : null
        }
        initialAccountType={type === 'organizer' ? 'organizer' : null}
        initialForgot={error === 'reset' || mode === 'forgot'}
      />
    </main>
  );
}
