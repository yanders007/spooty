import { HttpInterceptorFn } from '@angular/common/http';

/**
 * Ajoute le header `x-api-token` à toutes les requêtes API quand un token
 * est stocké dans le localStorage (`SPOOTY_API_TOKEN`, bouton clé dans l'UI).
 * Sans token stocké (backend sans API_TOKEN), l'intercepteur est transparent.
 */
export const apiTokenInterceptor: HttpInterceptorFn = (req, next) => {
  const token = localStorage.getItem('SPOOTY_API_TOKEN');
  if (!token || !req.url.startsWith('/api')) {
    return next(req);
  }
  return next(req.clone({ setHeaders: { 'x-api-token': token } }));
};
