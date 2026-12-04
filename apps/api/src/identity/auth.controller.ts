import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Req, Res } from '@nestjs/common';
import {
  changePasswordRequest,
  loginRequest,
  type LoginResponse,
  type MeResponse,
  mfaDisableRequest,
  mfaEnableRequest,
  mfaVerifyRequest,
  passwordResetConfirm,
  passwordResetRequest,
  refreshRequest,
  registerRequest,
  uuid,
  verifyEmailRequest,
} from '@abos/contracts';
import type { Response } from 'express';
import type { z } from 'zod';
import type { AppConfig } from '../config.js';
import { Public, RateLimit } from '../common/decorators.js';
import { AppError } from '../common/errors.js';
import { type AppRequest, clientIp, requireAuth, userAgent } from '../common/request.js';
import { CONFIG } from '../common/tokens.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { AuthService, type IssuedTokens } from './auth.service.js';

export const REFRESH_COOKIE = 'abos_rt';
const COOKIE_PATH = '/api/v1/auth';

const signInLimits = [
  { name: 'sign-in', limit: 20, windowSeconds: 600, by: 'ip' as const },
  { name: 'sign-in-hour', limit: 100, windowSeconds: 3600, by: 'ip' as const },
];

@Controller('auth')
export class AuthController {
  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  @Public()
  @RateLimit({ name: 'register', limit: 10, windowSeconds: 3600, by: 'ip' })
  @Post('register')
  @HttpCode(202)
  async register(
    @Body(new ZodPipe(registerRequest)) body: z.infer<typeof registerRequest>,
    @Req() req: AppRequest,
  ) {
    await this.auth.register(body, this.meta(req));
    return { status: 'verification_sent' as const };
  }

  @Public()
  @RateLimit({ name: 'verify-email', limit: 30, windowSeconds: 600, by: 'ip' })
  @Post('verify-email')
  @HttpCode(204)
  async verifyEmail(@Body(new ZodPipe(verifyEmailRequest)) body: z.infer<typeof verifyEmailRequest>) {
    await this.auth.verifyEmail(body.token);
  }

  @RateLimit({ name: 'resend-verification', limit: 5, windowSeconds: 3600, by: 'user' })
  @Post('resend-verification')
  @HttpCode(204)
  async resendVerification(@Req() req: AppRequest) {
    await this.auth.resendVerification(requireAuth(req));
  }

  @Public()
  @RateLimit(...signInLimits)
  @Post('login')
  @HttpCode(200)
  async login(
    @Body(new ZodPipe(loginRequest)) body: z.infer<typeof loginRequest>,
    @Req() req: AppRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LoginResponse> {
    const result = await this.auth.login(body, this.meta(req));
    if ('mfaRequired' in result) return result;
    return { mfaRequired: false, ...this.deliver(result, body.tokenDelivery, res) };
  }

  @Public()
  @RateLimit(...signInLimits)
  @Post('mfa/verify')
  @HttpCode(200)
  async verifyMfa(
    @Body(new ZodPipe(mfaVerifyRequest)) body: z.infer<typeof mfaVerifyRequest>,
    @Req() req: AppRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LoginResponse> {
    const tokens = await this.auth.verifyMfaLogin(body, this.meta(req));
    return { mfaRequired: false, ...this.deliver(tokens, body.tokenDelivery, res) };
  }

  @Public()
  @RateLimit({ name: 'refresh', limit: 120, windowSeconds: 600, by: 'ip' })
  @Post('refresh')
  @HttpCode(200)
  async refresh(
    @Body(new ZodPipe(refreshRequest)) body: z.infer<typeof refreshRequest>,
    @Req() req: AppRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    const fromCookie = (req.cookies as Record<string, string> | undefined)?.[REFRESH_COOKIE];
    const token = body.refreshToken ?? fromCookie;
    if (!token) throw new AppError('session_expired');
    try {
      const tokens = await this.auth.refresh(token);
      return this.deliver(tokens, body.refreshToken ? 'body' : body.tokenDelivery, res);
    } catch (e) {
      if (fromCookie) this.clearCookie(res);
      throw e;
    }
  }

  @Post('logout')
  @HttpCode(204)
  async logout(@Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(requireAuth(req));
    this.clearCookie(res);
  }

  @Get('me')
  me(@Req() req: AppRequest): Promise<MeResponse> {
    return this.auth.me(requireAuth(req));
  }

  @Public()
  @RateLimit({ name: 'password-reset', limit: 5, windowSeconds: 3600, by: 'ip' })
  @Post('password-reset/request')
  @HttpCode(202)
  async requestPasswordReset(
    @Body(new ZodPipe(passwordResetRequest)) body: z.infer<typeof passwordResetRequest>,
    @Req() req: AppRequest,
  ) {
    await this.auth.requestPasswordReset(body.email, this.meta(req));
    return { status: 'email_sent_if_account_exists' as const };
  }

  @Public()
  @RateLimit({ name: 'password-reset-confirm', limit: 20, windowSeconds: 3600, by: 'ip' })
  @Post('password-reset/confirm')
  @HttpCode(204)
  async confirmPasswordReset(
    @Body(new ZodPipe(passwordResetConfirm)) body: z.infer<typeof passwordResetConfirm>,
    @Req() req: AppRequest,
  ) {
    await this.auth.confirmPasswordReset(body.token, body.password, this.meta(req));
  }

  @RateLimit({ name: 'change-password', limit: 10, windowSeconds: 3600, by: 'user' })
  @Post('password')
  @HttpCode(204)
  async changePassword(
    @Body(new ZodPipe(changePasswordRequest)) body: z.infer<typeof changePasswordRequest>,
    @Req() req: AppRequest,
  ) {
    await this.auth.changePassword(requireAuth(req), body.currentPassword, body.newPassword, this.meta(req));
  }

  @Post('mfa/setup')
  @HttpCode(200)
  mfaSetup(@Req() req: AppRequest) {
    return this.auth.mfaSetup(requireAuth(req));
  }

  @RateLimit({ name: 'mfa-enable', limit: 10, windowSeconds: 600, by: 'user' })
  @Post('mfa/enable')
  @HttpCode(200)
  mfaEnable(
    @Body(new ZodPipe(mfaEnableRequest)) body: z.infer<typeof mfaEnableRequest>,
    @Req() req: AppRequest,
  ) {
    return this.auth.mfaEnable(requireAuth(req), body.code);
  }

  @RateLimit({ name: 'mfa-disable', limit: 10, windowSeconds: 600, by: 'user' })
  @Post('mfa/disable')
  @HttpCode(204)
  async mfaDisable(
    @Body(new ZodPipe(mfaDisableRequest)) body: z.infer<typeof mfaDisableRequest>,
    @Req() req: AppRequest,
  ) {
    await this.auth.mfaDisable(requireAuth(req), body.password, body.code);
  }

  @Get('sessions')
  async sessions(@Req() req: AppRequest) {
    return { items: await this.auth.listSessions(requireAuth(req)) };
  }

  @Delete('sessions/:id')
  @HttpCode(204)
  async revokeSession(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    await this.auth.revokeSession(requireAuth(req), id);
  }

  private meta(req: AppRequest) {
    return { ip: clientIp(req), userAgent: userAgent(req) };
  }

  /** Web: refresh token in an httpOnly cookie. Native apps: in the body, to keep in secure storage. */
  private deliver(tokens: IssuedTokens, delivery: 'cookie' | 'body', res: Response) {
    if (delivery === 'cookie') {
      res.cookie(REFRESH_COOKIE, tokens.refreshToken, {
        httpOnly: true,
        secure: this.config.cookieSecure,
        sameSite: 'strict',
        path: COOKIE_PATH,
        expires: tokens.refreshExpiresAt,
      });
      return { accessToken: tokens.accessToken, accessTokenExpiresAt: tokens.accessTokenExpiresAt };
    }
    return {
      accessToken: tokens.accessToken,
      accessTokenExpiresAt: tokens.accessTokenExpiresAt,
      refreshToken: tokens.refreshToken,
    };
  }

  private clearCookie(res: Response) {
    res.clearCookie(REFRESH_COOKIE, {
      path: COOKIE_PATH,
      httpOnly: true,
      sameSite: 'strict',
      secure: this.config.cookieSecure,
    });
  }
}
