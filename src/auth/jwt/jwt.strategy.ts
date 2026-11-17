import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { parse as parseCookie } from 'cookie';
import { Strategy } from 'passport-jwt';
import { AUTH_COOKIE_NAME } from '@/auth/cookie/authCookie';
import { RequestUser } from '@/common/types/request.type';
import { PrismaService } from '@/prisma/prisma.service';
import { JwtPayload } from '../types';
import type { Request } from 'express';

const extractTokenFromCookie = (req: Request): Nullable<string> => {
  const raw = req.headers.cookie;
  if (!raw) {
    return null;
  }
  return parseCookie(raw)[AUTH_COOKIE_NAME] ?? null;
};

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(private configService: ConfigService, private readonly prisma: PrismaService) {
    super({
      jwtFromRequest: extractTokenFromCookie,
      ignoreExpiration: false,
      secretOrKey: configService.getOrThrow<string>('jwtAccessSecret'),
    });
  }

  async validate(payload: JwtPayload): Promise<RequestUser> {
    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub }, select: { id: true, username: true, role: true },
    });
    if (!user) throw new UnauthorizedException('Account no longer exists');
    return user as RequestUser;
  }
}
