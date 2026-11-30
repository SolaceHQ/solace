import "server-only";
import { z } from "zod";
import { db } from "@/lib/db";
import { hashPassword, newId, verifyPassword } from "./crypto";

export interface User {
  id: string;
  email: string;
  name: string | null;
  hasPassword: boolean;
  google: boolean;
  createdAt: string;
}

export const emailSchema = z.string().trim().toLowerCase().max(254).email("Enter a valid email address.");
export const passwordSchema = z
  .string()
  .min(10, "Use at least 10 characters.")
  .max(200, "Use at most 200 characters.")
  .refine((p) => p.trim().length >= 10, "Use at least 10 characters that are not spaces.");
export const nameSchema = z.string().trim().max(80, "Use at most 80 characters.").optional();

type Row = { id: string; email: string; name: string | null; password_hash: string | null; google_sub: string | null; created_at: string | Date };
const toUser = (r: Row): User => ({ id: r.id, email: r.email, name: r.name, hasPassword: !!r.password_hash, google: !!r.google_sub, createdAt: new Date(r.created_at).toISOString() });

export async function findUserByEmail(email: string): Promise<(User & { passwordHash: string | null }) | null> {
  const [r] = await (await db()).query<Row>("SELECT * FROM users WHERE email = $1", [email.toLowerCase()]);
  return r ? { ...toUser(r), passwordHash: r.password_hash } : null;
}

export async function findUserById(id: string): Promise<User | null> {
  const [r] = await (await db()).query<Row>("SELECT * FROM users WHERE id = $1", [id]);
  return r ? toUser(r) : null;
}

export class EmailTaken extends Error {}

export async function createUser(email: string, password: string | null, name?: string | null, googleSub?: string | null): Promise<User> {
  const d = await db();
  const id = newId("usr");
  const hash = password ? await hashPassword(password) : null;
  try {
    const [r] = await d.query<Row>("INSERT INTO users (id, email, name, password_hash, google_sub) VALUES ($1, $2, $3, $4, $5) RETURNING *", [id, email.toLowerCase(), name || null, hash, googleSub ?? null]);
    return toUser(r);
  } catch (e) {
    if (/unique|duplicate/i.test(String((e as Error).message))) throw new EmailTaken("An account with this email already exists.");
    throw e;
  }
}

/** Email and password check. Same error, and comparable timing, whether the email exists or not. */
export async function verifyCredentials(email: string, password: string): Promise<User | null> {
  const u = await findUserByEmail(email);
  const ok = await verifyPassword(password, u?.passwordHash ?? null);
  return ok && u ? u : null;
}

export async function setPassword(userId: string, password: string) {
  await (await db()).query("UPDATE users SET password_hash = $1 WHERE id = $2", [await hashPassword(password), userId]);
}

export async function linkGoogle(userId: string, sub: string) {
  await (await db()).query("UPDATE users SET google_sub = $1 WHERE id = $2 AND google_sub IS NULL", [sub, userId]);
}

export async function findUserByGoogle(sub: string): Promise<User | null> {
  const [r] = await (await db()).query<Row>("SELECT * FROM users WHERE google_sub = $1", [sub]);
  return r ? toUser(r) : null;
}
