import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const installOfficialRemotionSkills = async (projectAbsPath: string): Promise<void> => {
  const command = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  try {
    await execFileAsync(
      command,
      [
        '--yes',
        '--loglevel=error',
        'skills@1.7.0',
        'add',
        'remotion-dev/skills',
        '--agent',
        'universal',
        '--skill',
        '*',
        '--yes',
      ],
      {
        cwd: projectAbsPath,
        maxBuffer: 10 * 1024 * 1024,
        shell: process.platform === 'win32',
        timeout: 180_000,
      },
    );
  } catch (error) {
    const stderr =
      typeof error === 'object' &&
      error !== null &&
      'stderr' in error &&
      typeof error.stderr === 'string'
        ? error.stderr.trim()
        : '';
    const detail = stderr || (error instanceof Error ? error.message : String(error));
    throw new Error(`Unable to install the official Remotion Agent Skills: ${detail}`, {
      cause: error,
    });
  }
};
