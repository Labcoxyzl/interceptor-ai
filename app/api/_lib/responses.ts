import { NextResponse } from "next/server";
import { ZodError } from "zod";

type ErrorBody = {
  code: string;
  message: string;
  details?: unknown;
};

export function ok<T>(data: T, status = 200) {
  return NextResponse.json(
    {
      success: true,
      data,
    },
    { status },
  );
}

export function fail(
  code: string,
  message: string,
  status: number,
  details?: unknown,
) {
  const error: ErrorBody = details
    ? { code, message, details }
    : { code, message };

  return NextResponse.json(
    {
      success: false,
      error,
    },
    { status },
  );
}

export async function readJsonBody(request: Request) {
  const maximumBytes = 1024 * 1024;
  const contentLength = Number(request.headers.get("content-length"));

  if (Number.isFinite(contentLength) && contentLength > maximumBytes) {
    throw new RequestValidationError("Request body is too large.");
  }

  if (!request.body) {
    throw new RequestValidationError("Request body must be valid JSON.");
  }

  try {
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;

    while (true) {
      const chunk = await reader.read();

      if (chunk.done) {
        break;
      }

      totalBytes += chunk.value.byteLength;

      if (totalBytes > maximumBytes) {
        await reader.cancel();
        throw new RequestValidationError("Request body is too large.");
      }

      chunks.push(chunk.value);
    }

    const body = new Uint8Array(totalBytes);
    let offset = 0;

    for (const chunk of chunks) {
      body.set(chunk, offset);
      offset += chunk.byteLength;
    }

    return JSON.parse(new TextDecoder().decode(body)) as unknown;
  } catch (error) {
    if (error instanceof RequestValidationError) {
      throw error;
    }

    throw new RequestValidationError("Request body must be valid JSON.");
  }
}

export class RequestValidationError extends Error {
  constructor(message: string, public readonly details?: unknown) {
    super(message);
    this.name = "RequestValidationError";
  }
}

export function validationFailure(error: unknown) {
  if (error instanceof ZodError) {
    return fail(
      "VALIDATION_ERROR",
      "Request body failed validation.",
      400,
      error.issues.map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
      })),
    );
  }

  if (error instanceof RequestValidationError) {
    return fail("VALIDATION_ERROR", error.message, 400, error.details);
  }

  return fail("VALIDATION_ERROR", "Request body failed validation.", 400);
}
