import type { FastifyInstance } from "fastify";
import bcrypt from "bcryptjs";
import { registerAuthenticationRoutes, type AuthenticationHost } from "@localapp/dsh-multiuser/auth-routes";
import { VERIFICATION_ME_COOKIE } from "../lib/verification-sessions.js";
import { findUserByName, findUserById, updateUserPasswordAndRevokeSessions, validateApiKey } from "../lib/meta-sqlite.js";
import { clearAuthSessionCookie, createAuthSessionForUserVersion, revokeAuthSession, setAuthSessionCookie } from "../lib/auth-sessions.js";
import type { PostgresAuthStore } from "../lib/postgres-auth.js";

export function createAuthenticationHost(app: FastifyInstance, postgres?: PostgresAuthStore): AuthenticationHost {
  return {
    findUserByName: postgres?.findUserByName.bind(postgres) ?? findUserByName,
    findUserById: postgres?.findUserById.bind(postgres) ?? findUserById,
    updateUserPasswordAndRevokeSessions: postgres?.updateUserPasswordAndRevokeSessions.bind(postgres) ?? updateUserPasswordAndRevokeSessions,
    createAuthSessionForUserVersion: postgres?.createAuthSessionForUserVersion.bind(postgres) ?? createAuthSessionForUserVersion,
    setAuthSessionCookie,
    validateApiKey: postgres?.validateApiKey.bind(postgres) ?? validateApiKey,
    comparePassword: (password, hash) => bcrypt.compare(password, hash),
    hashPassword: (password, rounds) => bcrypt.hash(password, rounds),
    visitorId: req => req.visitorId,
    async logout(req, reply) {
      if (req.authSessionTokenHash) {
        if (postgres) await postgres.revokeAuthSession(req.authSessionTokenHash);
        else revokeAuthSession(req.authSessionTokenHash);
      }
      clearAuthSessionCookie(req, reply);
    },
    verificationUser(req) {
      const verification = app.verificationSessions?.resolveFromFormalReferer(req.cookies?.[VERIFICATION_ME_COOKIE], req.headers.referer);
      return verification ? {
        id: verification.actorId, name: verification.actorName, role: "user",
        verificationIdentity: verification.identity, displayName: verification.actorName,
        avatarUrl: null, bio: null,
      } : undefined;
    },
  };
}

export async function authRoutes(app: FastifyInstance) {
  return registerAuthenticationRoutes(app, createAuthenticationHost(app));
}
