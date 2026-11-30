import "server-only";
import { DatabaseNotConfigured } from "@/lib/db";
import { currentUser } from "./session";

/** currentUser for public pages: no database configured means nobody is signed in, not an error page. */
export async function currentUserSafe() {
  try {
    return await currentUser();
  } catch (e) {
    if (e instanceof DatabaseNotConfigured) return null;
    throw e;
  }
}
