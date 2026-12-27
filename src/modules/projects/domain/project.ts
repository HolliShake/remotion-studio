import { BadRequestError } from '@/shared/errors';

export const PROJECT_NAME_MAX_LENGTH = 80;
export const PROJECT_DESCRIPTION_MAX_LENGTH = 500;
/** The project-level prompt one agent plans every scene from. */
export const PROJECT_PROMPT_MAX_LENGTH = 8000;

export type ProjectEntity = {
  id: string;
  userId: string;
  name: string;
  description: string | null;
  /** The project-level prompt one agent plans every scene from. */
  prompt: string | null;
  projectAbsPath: string;
  createdAt: Date;
  updatedAt: Date;
};

export const validateProjectName = (name: string): string => {
  const trimmed = name.trim();
  if (trimmed.length === 0 || trimmed.length > PROJECT_NAME_MAX_LENGTH) {
    throw new BadRequestError(
      `The project name must be between 1 and ${PROJECT_NAME_MAX_LENGTH} characters.`,
    );
  }
  return trimmed;
};

export const validateProjectPrompt = (prompt: string | null | undefined): string | null => {
  if (prompt == null) return null;
  const trimmed = prompt.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > PROJECT_PROMPT_MAX_LENGTH) {
    throw new BadRequestError(
      `The project prompt must be at most ${PROJECT_PROMPT_MAX_LENGTH} characters.`,
    );
  }
  return trimmed;
};

export const validateProjectDescription = (
  description: string | null | undefined,
): string | null => {
  if (description == null) return null;
  const trimmed = description.trim();
  if (trimmed.length > PROJECT_DESCRIPTION_MAX_LENGTH) {
    throw new BadRequestError(
      `The description must be at most ${PROJECT_DESCRIPTION_MAX_LENGTH} characters.`,
    );
  }
  return trimmed.length === 0 ? null : trimmed;
};
