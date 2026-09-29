import { Request, Response, NextFunction } from "express";
import { ZodSchema, ZodError } from "zod";

/**
 * Middleware factory — validates req.body against a Zod schema.
 * Returns 400 with field-level error details on failure.
 */
export function validateBody(schema: ZodSchema) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const result = schema.safeParse(req.body);
    if (!result.success) {
      const errors = (result.error as ZodError).errors.map(e => ({
        field  : e.path.join("."),
        message: e.message,
      }));
      res.status(400).json({ error: "Validation failed", errors });
      return;
    }
    req.body = result.data; // use the parsed & coerced data
    next();
  };
}
