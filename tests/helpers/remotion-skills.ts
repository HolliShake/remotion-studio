import fs from 'node:fs/promises';
import path from 'node:path';
import { createContainer } from '@/server/container';
import type { Db } from '@/server/db/db';
import { createFileWorkspace } from '@/modules/projects/infrastructure/file-workspace';
import type { RemotionSkillsInstaller } from '@/modules/projects/application/ports';

export const installTestRemotionSkills: RemotionSkillsInstaller = async (projectAbsPath) => {
  const skillDir = path.join(projectAbsPath, '.agents', 'skills', 'remotion-markup');
  await fs.mkdir(skillDir, { recursive: true });
  await fs.writeFile(
    path.join(skillDir, 'SKILL.md'),
    `---
name: remotion-markup
version: test
---
# Test-only Remotion skill fixture
`,
    'utf8',
  );
  await fs.writeFile(path.join(skillDir, 'sequencing.md'), '# Test sequencing reference\n', 'utf8');
};

export const createTestFileWorkspace = () => createFileWorkspace(installTestRemotionSkills);

export const createTestContainer = (db: Db) =>
  createContainer(db, { installRemotionSkills: installTestRemotionSkills });
