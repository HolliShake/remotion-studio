import type { Metadata } from 'next';
import { Toaster } from 'sonner';
import { Providers } from './providers';
import './globals.css';

export const metadata: Metadata = {
  title: 'AI Remotion Studio',
  description:
    'Local-first AI video studio: the database owns the timeline, the AI writes the item code.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang='en' className='dark'>
      <body className='min-h-screen bg-background text-foreground antialiased'>
        <Providers>{children}</Providers>
        <Toaster theme='dark' position='bottom-right' richColors />
      </body>
    </html>
  );
}
