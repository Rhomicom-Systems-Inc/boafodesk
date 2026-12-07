/** Looks up a string registered by a package under its namespace. */
export type Translate = (
  namespace: string,
  key: string,
  values?: Record<string, string | number>,
) => string;
