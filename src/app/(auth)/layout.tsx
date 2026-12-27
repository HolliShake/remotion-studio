import type { ReactNode } from 'react';
import { Clapperboard } from 'lucide-react';

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <main className='flex min-h-screen items-center justify-center bg-gradient-to-br from-background via-background to-[oklch(0.2_0.05_295)] p-6'>
      <div className='w-full max-w-sm'>
        <div className='mb-8 flex items-center justify-center gap-2 text-foreground'>
          <Clapperboard className='h-6 w-6 text-primary' />
          <span className='text-lg font-semibold tracking-tight'>AI Remotion Studio</span>
        </div>
        {children}
      </div>
    </main>
  );
}
