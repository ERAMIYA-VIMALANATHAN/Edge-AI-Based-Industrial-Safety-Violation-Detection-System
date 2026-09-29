import { Request, Response, NextFunction } from "express";
import { getSession, type SessionUser } from "../lib/sessions";
import { logger } from "../lib/logger";

// Extend Express Request to carry the authenticated user
export interface AuthRequest extends Request {
  user: SessionUser;
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const header = req.headers.authorization;

  if (!header?.startsWith("Bearer ")) {
    res.status(401).json({ error: "Unauthorized — missing or malformed token" });
    return;
  }

  const token = header.slice(7);
  const user  = getSession(token);

  if (!user) {
    logger.warn({ ip: (req as any).ip, url: req.url }, "AUTH: invalid/expired token rejected");
    res.status(401).json({ error: "Unauthorized — invalid or expired session" });
    return;
  }

  (req as AuthRequest).user = user;
  next();
}
