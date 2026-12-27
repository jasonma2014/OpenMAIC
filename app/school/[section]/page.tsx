import { notFound } from 'next/navigation';
import { SchoolSectionPage } from '@/components/saas/school-section-page';
import { isSchoolSection } from '@/lib/saas/workspace-view';

export default async function SchoolPage({ params }: { params: Promise<{ section: string }> }) {
  const { section } = await params;
  if (!isSchoolSection(section)) notFound();
  return <SchoolSectionPage section={section} />;
}
