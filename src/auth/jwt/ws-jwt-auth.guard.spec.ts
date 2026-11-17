import { ExecutionContext } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { WsException } from '@nestjs/websockets';
import { Socket } from 'socket.io';
import { Role } from '@/common/enums/role.enum';
import { PrismaService } from '@/prisma/prisma.service';
import { WsJwtAuthGuard } from './ws-jwt-auth.guard';

describe('WebSocket session freshness', () => {
  const secret = 'isolated-ws-auth-test';
  const jwt = new JwtService({ secret });
  const findUnique = jest.fn();
  const disconnect = jest.fn();
  const guard = new WsJwtAuthGuard(jwt, { getOrThrow: () => secret } as unknown as ConfigService,
    { user: { findUnique } } as unknown as PrismaService);
  const original = { id: 'owner', username: 'old-name', role: Role.SuperUser };
  const socket = (expiresIn = 3600) => ({ id: 'socket', data: { user: original },
    disconnect,
    handshake: { headers: { cookie: `access_token=${jwt.sign({ sub: original.id, ...original }, { expiresIn })}` } },
  }) as unknown as Socket;
  const context = (client: Socket) => ({ switchToWs: () => ({ getClient: () => client }) }) as unknown as ExecutionContext;

  beforeEach(() => jest.clearAllMocks());

  it('refreshes the stored role and username even when the socket already has a user', async () => {
    const client = socket();
    findUnique.mockResolvedValue({ ...original, username: 'current-name', role: Role.Demo });
    expect(await guard.canActivate(context(client))).toBe(true);
    expect(client.data.user).toEqual({ ...original, username: 'current-name', role: Role.Demo });
    findUnique.mockResolvedValue({ ...original, role: Role.User });
    await guard.canActivate(context(client));
    expect(client.data.user.role).toBe(Role.User);
    expect(findUnique).toHaveBeenCalledTimes(2);
    expect(disconnect).not.toHaveBeenCalled();
  });

  it('rejects a deleted account on its next event despite a valid cached session', async () => {
    findUnique.mockResolvedValue(null);
    const client = socket();
    await expect(guard.canActivate(context(client))).rejects.toBeInstanceOf(WsException);
    expect(disconnect).toHaveBeenCalledWith(true);
    expect(client.data.user).toBeUndefined();
  });

  it('rechecks cookie expiry on each event instead of accepting a cached user', async () => {
    const client = socket(-1);
    await expect(guard.canActivate(context(client))).rejects.toBeInstanceOf(WsException);
    expect(findUnique).not.toHaveBeenCalled();
    expect(disconnect).toHaveBeenCalledWith(true);
    expect(client.data.user).toBeUndefined();
  });

  it('closes an unverified session without exposing database failures', async () => {
    findUnique.mockRejectedValueOnce(new Error('private database details'));
    const client = socket();
    await expect(guard.canActivate(context(client))).rejects.toThrow('Unauthorized: missing or invalid access token');
    expect(disconnect).toHaveBeenCalledWith(true);
    expect(client.data.user).toBeUndefined();
  });
});
