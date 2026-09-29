import { randomBytes } from "crypto";

export type SessionUser = {
  id: string;
  username: string;
  role: string;
  name: string;
};

type Session = SessionUser & {
  createdAt:    number;  // hard max: 8 hours from creation
  lastActiveAt: number;  // idle timeout: 15 minutes since last use
};

const HARD_TTL_MS = 8  * 60 * 60 * 1000; // 8 hours absolute max
const IDLE_TTL_MS = 15 * 60 * 1000;       // 15 minutes idle timeout

const store = new Map<string, Session>();

export function generateToken(): string {
  return randomBytes(32).toString("hex"); // 256-bit secure token
}

export function createSession(user: SessionUser): string {
  const token = generateToken();
  const now   = Date.now();
  store.set(token, { ...user, createdAt: now, lastActiveAt: now });
  return token;
}

export function getSession(token: string): SessionUser | null {
  const session = store.get(token);
  if (!session) return null;

  const now = Date.now();

  // Hard expiry — absolute 8-hour limit regardless of activity
  if (now - session.createdAt > HARD_TTL_MS) {
    store.delete(token);
    return null;
  }

  // Idle expiry — 15 minutes since last request
  if (now - session.lastActiveAt > IDLE_TTL_MS) {
    store.delete(token);
    return null;
  }

  // Refresh idle timer on every valid use
  session.lastActiveAt = now;

  return { id: session.id, username: session.username, role: session.role, name: session.name };
}

export function deleteSession(token: string): void {
  store.delete(token);
}

// Clean up expired sessions every 10 minutes to prevent memory leak
setInterval(() => {
  const now = Date.now();
  for (const [token, session] of store.entries()) {
    if (now - session.createdAt > HARD_TTL_MS || now - session.lastActiveAt > IDLE_TTL_MS) {
      store.delete(token);
    }
  }
}, 10 * 60 * 1000);
