import { Request, Response, NextFunction } from "express";
import { AuthRequest } from "./auth";

/**
 * Role hierarchy:
 *   viewer     — read-only access to all data
 *   supervisor — read + acknowledge/resolve alerts
 *   admin      — full access including settings, delete operations
 */
const ROLE_RANK: Record<string, number> = {
  viewer:     1,
  supervisor: 2,
  admin:      3,
};

/**
 * requireRole("admin")      — only admins
 * requireRole("supervisor") — supervisors AND admins
 */
export function requireRole(minimum: "viewer" | "supervisor" | "admin") {
  return (req: Request, res: Response, next: NextFunction): void => {
    const user = (req as AuthRequest).user;
    if (!user) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    const userRank = ROLE_RANK[user.role] ?? 0;
    const minRank  = ROLE_RANK[minimum]   ?? 99;
    if (userRank < minRank) {
      res.status(403).json({
        error: `Forbidden — requires '${minimum}' role (your role: '${user.role}')`,
      });
      return;
    }
    next();
  };
}
