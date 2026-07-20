export function jsonRequest(path: string, body: unknown, init?: RequestInit) {
  return new Request(`http://localhost${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...init?.headers,
    },
    body: JSON.stringify(body),
    ...init,
  });
}

export async function readJson(response: Response) {
  return (await response.json()) as Record<string, unknown>;
}

export function withEnv(
  updates: Record<string, string | undefined>,
  run: () => Promise<void> | void,
) {
  const previous = Object.fromEntries(
    Object.keys(updates).map((key) => [key, process.env[key]]),
  );

  Object.entries(updates).forEach(([key, value]) => {
    if (value === undefined) {
      delete process.env[key];
      return;
    }

    process.env[key] = value;
  });

  const restore = () => {
    Object.entries(previous).forEach(([key, value]) => {
      if (value === undefined) {
        delete process.env[key];
        return;
      }

      process.env[key] = value;
    });
  };

  try {
    const result = run();

    if (result instanceof Promise) {
      return result.finally(restore);
    }

    restore();
    return undefined;
  } catch (error) {
    restore();
    throw error;
  }
}
