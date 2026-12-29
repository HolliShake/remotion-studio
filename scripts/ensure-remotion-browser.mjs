#!/usr/bin/env node
import { ensureBrowser } from '@remotion/renderer';

const browser = await ensureBrowser({ chromeMode: 'headless-shell' });
if (browser.type === 'no-browser') {
  throw new Error('Remotion could not install its headless Chrome browser.');
}

process.stdout.write(`Remotion headless Chrome is ready at ${browser.path}\n`);
