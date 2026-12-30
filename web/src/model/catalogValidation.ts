const CATALOG_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function expectRecord(data: unknown, path: string): Record<string, unknown> {
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    throw new Error(`${path} must be an object.`);
  }

  return data as Record<string, unknown>;
}

export function assertKnownKeys(
  data: Record<string, unknown>,
  path: string,
  knownKeys: string[],
) {
  const allowedKeys = new Set(knownKeys);
  for (const key of Object.keys(data)) {
    if (!allowedKeys.has(key)) {
      throw new Error(`${path}.${key} is not supported.`);
    }
  }
}

export function expectNonEmptyString(data: unknown, path: string): string {
  if (typeof data !== "string" || data.trim() === "") {
    throw new Error(`${path} must be a non-empty string.`);
  }

  return data;
}

export function expectCatalogId(data: unknown, path: string): string {
  const value = expectNonEmptyString(data, path);
  if (!CATALOG_ID_PATTERN.test(value)) {
    throw new Error(
      `${path} must use lowercase letters, numbers, and hyphen separators.`,
    );
  }

  return value;
}
