import { isSaasEnabled } from '@/lib/config/feature-flags';
import { ApplicationShell } from '@/app/application-shell';

export { metadata } from '@/app/application-shell';

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return <ApplicationShell saasEnabled={isSaasEnabled()}>{children}</ApplicationShell>;
}
