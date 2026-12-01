import { notFound } from 'next/navigation';
import { StudentInviteForm } from './form';

export const dynamic = 'force-dynamic';

/**
 * U16-a: the only public page a student account comes from in university mode.
 * The token is checked when the form is submitted, so an unknown or spent link
 * fails on the server rather than pretending the invitation exists.
 */
export default async function JoinInvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!token || token.length > 128) notFound();
  return <StudentInviteForm token={token} />;
}
