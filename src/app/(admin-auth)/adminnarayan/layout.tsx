import { ReactNode } from 'react';

export const metadata = {
  robots: { index: false, follow: false, noarchive: true, nosnippet: true },
};

export default function AdminAuthLayout({ children }: { children: ReactNode }) {
  return children;
}
