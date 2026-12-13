import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { timingSafeEqual } from 'crypto';
import { EnvironmentEnum } from '../environmentEnum';

/** Comparaison à temps constant d'un token fourni. */
export function isApiTokenValid(
  provided: string | undefined,
  expected: string | undefined,
): boolean {
  if (!expected) return true;
  if (!provided) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** Déconnecte un client WebSocket si API_TOKEN est défini et invalide/absent. */
export function rejectUnauthorizedSocket(client: any): void {
  const expected = process.env[EnvironmentEnum.API_TOKEN];
  if (!expected) return;
  const provided =
    client?.handshake?.auth?.token ??
    client?.handshake?.headers?.['x-api-token'];
  if (!isApiTokenValid(provided, expected)) {
    client?.disconnect?.(true);
  }
}

/**
 * Auth optionnelle par token partagé (`API_TOKEN`).
 * - Non définie : tout est ouvert (comportement historique, LAN/usage perso).
 * - Définie : header `x-api-token: <token>`, `Authorization: Bearer <token>`
 *   ou `?token=` (download <a href>) requis sur toutes les routes /api,
 *   sauf le healthcheck `GET /api` (Docker/Render en ont besoin).
 * Le frontend envoie le token (localStorage `SPOOTY_API_TOKEN`) via
 * l'intercepteur HTTP et l'auth du socket.
 */
@Injectable()
export class ApiTokenGuard implements CanActivate {
  constructor(private readonly configService: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const expected =
      this.configService.get<string>(EnvironmentEnum.API_TOKEN) ||
      process.env[EnvironmentEnum.API_TOKEN];
    if (!expected) return true;

    const req = context.switchToHttp().getRequest();
    const method: string = req.method ?? '';
    const path: string = req.path ?? req.url ?? '';
    if (method === 'GET' && (path === '/api' || path === '/api/')) {
      return true;
    }

    const authHeader: string | undefined = req.headers?.authorization;
    const provided =
      (req.headers?.['x-api-token'] as string | undefined) ??
      (authHeader?.startsWith('Bearer ')
        ? authHeader.slice('Bearer '.length)
        : undefined) ??
      (req.query?.token as string | undefined);

    if (!isApiTokenValid(provided, expected)) {
      throw new UnauthorizedException('Invalid or missing API token');
    }
    return true;
  }
}
