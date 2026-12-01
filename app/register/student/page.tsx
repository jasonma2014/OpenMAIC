import { notFound } from 'next/navigation';

import { AccountForm } from '@/components/saas/account-form';
import { isUniversityModePublic } from '@/lib/config/feature-flags';

export default function RegisterStudentPage() {
  if (isUniversityModePublic()) notFound();
  return <AccountForm mode="register-student" />;
}
