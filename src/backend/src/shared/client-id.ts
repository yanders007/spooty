import { Server, Socket } from 'socket.io';
import { rejectUnauthorizedSocket } from '../auth/api-token.guard';

export function normalizeClientId(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 128) return undefined;
  return trimmed;
}

export function extractSocketClientId(client: any): string | undefined {
  return (
    normalizeClientId(client?.handshake?.auth?.clientId) ??
    normalizeClientId(client?.handshake?.headers?.['x-client-id'])
  );
}

export function clientRoom(clientId: string): string {
  return `client:${clientId}`;
}

export function joinClientRoom(client: Socket): void {
  rejectUnauthorizedSocket(client);
  const clientId = extractSocketClientId(client);
  if (clientId) {
    client.join(clientRoom(clientId));
  }
}

export function emitToClient(
  io: Server | undefined,
  clientId: string | undefined,
  event: string,
  payload: any,
): void {
  if (!io) return;
  if (clientId) {
    io.to(clientRoom(clientId)).emit(event, payload);
  } else {
    io.emit(event, payload);
  }
}
