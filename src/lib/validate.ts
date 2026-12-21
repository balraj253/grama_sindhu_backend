import type { z } from "zod";
import { HttpError } from "../utils/http-error.js";

/** Parses `input` with `schema`, or throws a 400 listing each invalid field. */
export const parse = <S extends z.ZodType>(schema: S, input: unknown): z.infer<S> => {
  const result = schema.safeParse(input);
  if (!result.success) {
    const fields = result.error.issues.map((issue) => ({ field: issue.path.join("."), message: issue.message }));
    throw new HttpError(400, "Please check the highlighted fields.", { fields });
  }
  return result.data;
};
