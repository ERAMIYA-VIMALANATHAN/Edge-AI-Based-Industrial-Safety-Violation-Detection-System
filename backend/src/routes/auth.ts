import { Router, type IRouter } from "express";
import bcrypt from "bcryptjs";
import rateLimit from "express-rate-limit";
import { createSession, deleteSession, getSession } from "../lib/sessions";
import { logger } from "../lib/logger";

// Max 10 login attempts per IP per 15 minutes
const loginLimiter = rateLimit({
  windowMs : 15 * 60 * 1000,
  max      : 10,
  message  : { error: "Too many login attempts — try again in 15 minutes" },
  standardHeaders: true,
  legacyHeaders  : false,
});

const router: IRouter = Router();

// Passwords hashed with bcrypt rounds=10 at module load (one-time, not per-request)
const USERS = [
  {
    id: "u1", username: "admin", role: "admin" as const, name: "Admin User",
    passwordHash: bcrypt.hashSync("admin123", 10),
  },
  {
    id: "u2", username: "supervisor", role: "supervisor" as const, name: "John Supervisor",
    passwordHash: bcrypt.hashSync("super123", 10),
  },
  {
    id: "u3", username: "viewer", role: "viewer" as const, name: "View Only",
    passwordHash: bcrypt.hashSync("view123", 10),
  },
];

router.post("/auth/login", loginLimiter, async (req, res): Promise<void> => {
  const { username, password } = req.body ?? {};

  if (!username || !password) {
    res.status(400).json({ error: "Missing username or password" });
    return;
  }

  const user = USERS.find(u => u.username === username);
  if (!user || !bcrypt.compareSync(password, user.passwordHash)) {
    logger.warn({ username, ip: req.ip }, "AUTH: failed login attempt");
    res.status(401).json({ error: "Invalid credentials" });
    return;
  }

  const userData = { id: user.id, username: user.username, role: user.role, name: user.name };
  const token    = createSession(userData);
  logger.info({ username: user.username, role: user.role, ip: req.ip }, "AUTH: login successful");
  res.json({ token, user: userData });
});

router.post("/auth/logout", async (req, res): Promise<void> => {
  const header = req.headers.authorization;
  if (header?.startsWith("Bearer ")) {
    deleteSession(header.slice(7));
  }
  res.json({ message: "Logged out" });
});

router.get("/auth/me", async (req, res): Promise<void> => {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  const user = getSession(header.slice(7));
  if (!user) {
    res.status(401).json({ error: "Invalid or expired session" });
    return;
  }
  res.json(user);
});

export default router;
