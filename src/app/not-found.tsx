import Link from 'next/link';
import { LocalizedText } from '@/components/i18n/localized-text';

export default function NotFound() {
  return (
    <div className="min-h-[60vh] flex flex-col items-center justify-center p-6 text-center">
      <div className="rounded-full bg-muted/30 p-4 mb-4">
        <span className="text-3xl font-bold text-muted-foreground">404</span>
      </div>
      <h2 className="text-xl font-semibold mb-2">{<LocalizedText value={"Page Not Found"} />}</h2>
      <p className="text-sm text-muted-foreground max-w-sm mb-6">
        {<LocalizedText value={"\r\n        The page you are looking for does not exist or has been moved.\r\n      "} />}</p>
      <Link
        href="/"
        className="px-4 py-2 bg-primary text-primary-foreground text-sm font-medium rounded-lg hover:opacity-90 transition-opacity"
      >
        {<LocalizedText value={"\r\n        Return to Home\r\n      "} />}</Link>
    </div>
  );
}
