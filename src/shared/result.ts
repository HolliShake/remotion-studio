import type { Result } from 'neverthrow';
import type { DomainError } from './errors';

export type CommandResult<T> = Result<T, DomainError>;
export type { Result };
