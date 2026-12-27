// Browser-only harness for legacy IndexedDB and provider UI contracts. Never deployed.
import { ApplicationShell } from '@/app/application-shell';

export { metadata } from '@/app/application-shell';

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return <ApplicationShell saasEnabled={false}>{children}</ApplicationShell>;
}
