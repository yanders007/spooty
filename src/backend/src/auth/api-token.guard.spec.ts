import { ApiTokenGuard, isApiTokenValid } from './api-token.guard';
import { UnauthorizedException } from '@nestjs/common';

function ctx(method: string, path: string, headers: any = {}, query: any = {}) {
  return {
    switchToHttp: () => ({
      getRequest: () => ({ method, path, url: path, headers, query }),
    }),
  } as any;
}

describe('ApiTokenGuard', () => {
  const configWithToken: any = { get: () => 's3cret-token' };
  const guard = new ApiTokenGuard(configWithToken);

  it('isApiTokenValid is constant-time shaped and strict', () => {
    expect(isApiTokenValid('s3cret-token', 's3cret-token')).toBe(true);
    expect(isApiTokenValid('wrong-token!', 's3cret-token')).toBe(false);
    expect(isApiTokenValid(undefined, 's3cret-token')).toBe(false);
    expect(isApiTokenValid('anything', undefined)).toBe(true);
  });

  it('allows the healthcheck without token', () => {
    expect(guard.canActivate(ctx('GET', '/api'))).toBe(true);
  });

  it('rejects API calls without token and accepts header/query token', () => {
    expect(() => guard.canActivate(ctx('GET', '/api/playlist'))).toThrow(
      UnauthorizedException,
    );
    expect(
      guard.canActivate(
        ctx('GET', '/api/playlist', { 'x-api-token': 's3cret-token' }),
      ),
    ).toBe(true);
    expect(
      guard.canActivate(
        ctx('GET', '/api/track/download/1', {}, { token: 's3cret-token' }),
      ),
    ).toBe(true);
  });

  it('is fully open when API_TOKEN is not configured', () => {
    const openGuard = new ApiTokenGuard({ get: () => undefined } as any);
    const prev = process.env.API_TOKEN;
    delete process.env.API_TOKEN;
    try {
      expect(openGuard.canActivate(ctx('GET', '/api/playlist'))).toBe(true);
    } finally {
      if (prev !== undefined) process.env.API_TOKEN = prev;
    }
  });
});
