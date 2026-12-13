import { HttpInterceptorFn } from '@angular/common/http';
import { getClientId } from './client-id';

/**
 * Ajoute les headers `x-client-id` (isolation par navigateur/appareil) et
 * `x-api-token` (si `SPOOTY_API_TOKEN` est stocké dans le localStorage)
 * à toutes les requêtes API.
 */
export const apiTokenInterceptor: HttpInterceptorFn = (req, next) => {
  if (!req.url.startsWith('/api')) {
    return next(req);
  }
  const headers: Record<string, string> = {};
  const clientId = getClientId();
  if (clientId) {
    headers['x-client-id'] = clientId;
  }
  const token = localStorage.getItem('SPOOTY_API_TOKEN');
  if (token) {
    headers['x-api-token'] = token;
  }
  return Object.keys(headers).length ? next(req.clone({ setHeaders: headers })) : next(req);
};
