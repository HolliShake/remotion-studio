const AUTHORIZATION_ERROR =
  /authorization error|unauthori[sz]ed|credentials? (?:may be )?(?:expired|invalid)|authentication failed/i;

export const isAuthorizationFailure = (error: unknown): boolean => {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current; depth += 1) {
    if (typeof current !== 'object') {
      return AUTHORIZATION_ERROR.test(String(current));
    }

    if (
      ('status' in current && current.status === 401) ||
      ('statusCode' in current && current.statusCode === 401)
    ) {
      return true;
    }
    const message =
      current instanceof Error
        ? current.message
        : 'message' in current && typeof current.message === 'string'
          ? current.message
          : '';
    if (AUTHORIZATION_ERROR.test(message)) return true;
    current = 'cause' in current ? current.cause : undefined;
  }
  return false;
};
