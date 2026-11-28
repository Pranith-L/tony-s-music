import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { prisma } from '../prisma.js';
import { supabase } from '../supabase.js';
import { signingSecret } from '../security.js';

const JWT_SECRET = signingSecret('JWT_SECRET');

export interface AuthenticatedUser {
  id: string;
  email: string;
  name: string;
  role: string;
  avatar?: string | null;
}

declare global {
  namespace Express {
    interface User extends AuthenticatedUser {}
  }
}

export interface AuthRequest extends Request {
  user?: AuthenticatedUser;
}

export function generateToken(user: AuthenticatedUser): string {
  return jwt.sign(
    { id: user.id, email: user.email, name: user.name, role: user.role },
    JWT_SECRET,
    { expiresIn: '14d' }
  );
}

/**
 * Universal token resolver supporting both local HMAC JWTs and Supabase Auth ES256 tokens.
 */
export async function resolveUserFromToken(token: string): Promise<AuthenticatedUser | null> {
  if (!token) return null;

  // Resolve every verified identity against the current database role.
  try {
    const decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
    if (typeof decoded !== 'string' && typeof decoded.id === 'string') {
      return await prisma.user.findUnique({
        where: { id: decoded.id },
        select: { id: true, email: true, name: true, role: true, avatar: true },
      });
    }
  } catch {
    // Supabase tokens use the project's own signing keys.
  }

  try {
    const { data, error } = await supabase.auth.getUser(token);
    if (error || !data.user) return null;
    return await prisma.user.findUnique({
      where: { id: data.user.id },
      select: { id: true, email: true, name: true, role: true, avatar: true },
    });
  } catch {
    return null;
  }

  return null;
}

export async function authenticateUser(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  const authHeader = req.headers.authorization;
  const token = authHeader?.startsWith('Bearer ')
    ? authHeader.substring(7)
    : req.cookies?.token;

  if (!token) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  const user = await resolveUserFromToken(token);
  if (!user) {
    res.status(401).json({ error: 'Invalid or expired token' });
    return;
  }

  req.user = user;
  next();
}

export function requireAdmin(req: AuthRequest, res: Response, next: NextFunction): void {
  if (!req.user || req.user.role !== 'ADMIN') {
    res.status(403).json({ error: 'Access denied. Administrator privileges required.' });
    return;
  }
  next();
}

export async function optionalAuth(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  const authHeader = req.headers.authorization;
  const token = authHeader?.startsWith('Bearer ')
    ? authHeader.substring(7)
    : req.cookies?.token;

  if (token) {
    const user = await resolveUserFromToken(token);
    if (user) {
      req.user = user;
    }
  }
  next();
}

