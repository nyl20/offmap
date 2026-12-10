import { AuthStage } from '@/components/auth/auth-shell';
import { SignInExperience } from '@/components/auth/sign-in-experience';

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

  // The card renders its own heading for whichever view it's on (sign in,
  // sign up, organizer sign-up, forgot password).
  return (
    <AuthStage>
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
    </AuthStage>
  );
}
